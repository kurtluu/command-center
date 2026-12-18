import assert from "node:assert/strict";
import { closeSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { GET, POST } from "../src/app/api/wins/route.ts";
import { DELETE, PATCH } from "../src/app/api/wins/[id]/route.ts";
import { addWin, deleteWin, listWins, parseWinInput, summarizeWins, updateWin, winsToday, type WinInput } from "../src/lib/wins.ts";

function useFile(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "command-center-wins-"));
  const path = join(directory, "storage", "wins.json");
  const previous = process.env.WINS_FILE_PATH;
  process.env.WINS_FILE_PATH = path;
  t.after(() => {
    if (previous === undefined) delete process.env.WINS_FILE_PATH;
    else process.env.WINS_FILE_PATH = previous;
    rmSync(directory, { recursive: true, force: true });
  });
  return path;
}

function input(date: string, title = "Faster search"): WinInput {
  return {
    date, title, whyItMatters: "Results are easier to find.", beforeMetric: "8 s, 70%", afterMetric: "3 s, 88%",
    proofUrl: "https://example.com/eval", proofLabel: "Eval", learning: "Measure speed and correctness together.",
  };
}

test("seeds today's entry once and leaves an intentionally empty log empty", t => {
  const path = useFile(t);
  const [win] = listWins();
  assert.equal(win.title, "Obsidian vault reorg + evals");
  assert.equal(win.date, winsToday(win.createdAt));
  assert.match(win.id, /^[\da-f-]{36}$/);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), [win]);
  assert.deepEqual(listWins(), [win]);
  assert.equal(deleteWin(win.id), true);
  assert.deepEqual(listWins(), []);
});

test("creates, edits and deletes using atomic file replacement", t => {
  const path = useFile(t);
  const initial = listWins();
  const fd = openSync(path, "r");
  try {
    const added = addWin(input("2026-12-18"));
    assert.deepEqual(JSON.parse(readFileSync(fd, "utf8")), initial);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), [...initial, added]);
    assert.deepEqual(readdirSync(dirname(path)), ["wins.json"]);
    const updated = updateWin(added.id, { title: "Edited" });
    assert.deepEqual(updated, { ...added, title: "Edited" });
    assert.deepEqual(listWins().find(win => win.id === added.id), updated);
    assert.equal(updateWin("unknown", { title: "Ignored" }), null);
    assert.equal(deleteWin(added.id), true);
    assert.equal(deleteWin(added.id), false);
    assert.deepEqual(listWins(), initial);
  } finally {
    closeSync(fd);
  }
});

test("does not overwrite unreadable win data", t => {
  const path = useFile(t);
  listWins();
  writeFileSync(path, "{broken");
  assert.throws(() => addWin(input("2026-12-18")), SyntaxError);
  assert.equal(readFileSync(path, "utf8"), "{broken");
});

test("summarizes a week crossing a month boundary without including the next Monday", () => {
  const [outside, monday, day, monthOnly, nextMonday] = ["2026-11-29", "2026-11-30", "2026-12-02", "2026-12-28", "2026-12-07"]
    .map((date, index) => ({ ...input(date), id: String(index), createdAt: index }));
  const range = { date: "2026-12-02", weekStart: "2026-11-30", month: "2026-12" };
  assert.deepEqual(summarizeWins([outside, monday, day, monthOnly, nextMonday], range), {
    dayWins: [day], weekWins: [monday, day], monthWins: [day, monthOnly, nextMonday], dayCount: 1, weekCount: 2, monthCount: 3,
  });
  assert.deepEqual(summarizeWins([], range), { dayWins: [], weekWins: [], monthWins: [], dayCount: 0, weekCount: 0, monthCount: 0 });
});

test("proof URLs require explicit HTTP(S) and are stored normalized", () => {
  assert.equal(parseWinInput({ proofUrl: "https:example.com/eval" }, true), null);
  assert.equal(parseWinInput({ proofUrl: "https://[invalid" }, true), null);
  assert.deepEqual(parseWinInput({ proofUrl: "HTTPS://example.com/eval" }, true), { proofUrl: "https://example.com/eval" });
  assert.deepEqual(parseWinInput({ proofUrl: "https://EXAMPLE.com:443/eval run" }, true), { proofUrl: "https://example.com/eval%20run" });
  assert.deepEqual(parseWinInput({ proofUrl: "http://example.com" }, true), { proofUrl: "http://example.com/" });
  assert.deepEqual(parseWinInput({ proofUrl: "" }, true), { proofUrl: "" });
});

test("Wins API validates input and returns deduplicated wins with period counts", async t => {
  useFile(t);
  deleteWin(listWins()[0].id);
  const query = "http://localhost/api/wins?date=2026-12-02&week=2026-11-30&month=2026-12";
  const request = (method: string, body?: unknown) => new Request("http://localhost/api/wins", {
    method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.deepEqual(await GET(new Request(query)).json(), { wins: [], dayCount: 0, weekCount: 0, monthCount: 0 });
  assert.equal(GET(new Request(query + "9")).status, 400);
  assert.equal((await POST(request("POST", { date: "2026-12-02", title: " " }))).status, 400);
  assert.equal((await POST(request("POST", input("2026-02-30")))).status, 400);
  assert.equal((await POST(request("POST", { ...input("2026-12-02"), proofUrl: "javascript:void(0)" }))).status, 400);
  const response = await POST(request("POST", input("2026-12-02")));
  assert.equal(response.status, 201);
  const win = await response.json();
  assert.deepEqual(await GET(new Request(query)).json(), { wins: [win], dayCount: 1, weekCount: 1, monthCount: 1 });
  const context = { params: Promise.resolve({ id: win.id }) };
  assert.equal((await PATCH(request("PATCH", { title: "" }), context)).status, 400);
  const updated = await PATCH(request("PATCH", { learning: "A sharper reflection." }), context);
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), { ...win, learning: "A sharper reflection." });
  assert.equal((await DELETE(request("DELETE"), context)).status, 204);
  assert.equal((await DELETE(request("DELETE"), context)).status, 404);
  assert.equal((await PATCH(request("PATCH", { title: "Missing" }), context)).status, 404);
});
