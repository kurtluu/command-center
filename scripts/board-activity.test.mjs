import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { cancelRun, isRunning, savedResult, startRun } from "../src/lib/agents.ts";
import { getAppCards } from "../src/lib/apps.ts";
import { recordActivity } from "../src/lib/board-activity.ts";
import { boardRunOutput, listBoardRuns } from "../src/lib/board-runs.ts";
import { addCardComment, getBoard, getCardActivity, moveCard } from "../src/lib/board.ts";
import { cardCycle } from "../src/lib/cycles.ts";

function useBoardConfig(t) {
  const dir = mkdtempSync(join(tmpdir(), "board-activity-"));
  const env = { NOTION_TOKEN: "stub", COMMAND_CENTER_CONFIG: join(dir, "config.json"), COMMAND_CENTER_ACTIVITY_DIR: join(dir, "activity") };
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const config = JSON.parse(readFileSync("config/command-center.example.json", "utf8"));
  const command = join(dir, "agent");
  Object.assign(config.board.agents, { vaultDir: dir, resultsDir: dir, claude: { command } });
  return { dir, config, command };
}

test("Notion card activity keeps comments, actual transitions and independently readable same-day runs", async t => {
  const { command, config } = useBoardConfig(t);
  writeFileSync(process.env.COMMAND_CENTER_CONFIG, JSON.stringify(config));
  const page = {
    id: "abcd1234-aabb",
    parent: { data_source_id: config.board.notion.tasks },
    last_edited_time: new Date().toISOString(),
    properties: {
      Name: { title: [{ plain_text: "Test activity" }] },
      Agent: { select: { name: "Claude Code" } },
      Status: { status: { name: "This week" } },
    },
  };
  let rejectUpdate = false;
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith(`/pages/${page.id}`)) {
      if (init.method === "PATCH") {
        if (rejectUpdate) return new Response("Update rejected", { status: 500 });
        Object.assign(page.properties, JSON.parse(init.body).properties);
      }
      return Response.json(page);
    }
    return Response.json({ results: url.includes(config.board.notion.tasks) ? [page] : [], has_more: false });
  });

  assert.deepEqual(await getCardActivity(page.id), []);
  await assert.rejects(addCardComment(page.id, "  "), /Write a comment/);
  await addCardComment(page.id, "  First comment\nSecond line  ");
  await moveCard(page.id, "doing");
  await moveCard(page.id, "doing"); // Same status is not a change.
  rejectUpdate = true;
  await assert.rejects(moveCard(page.id, "done"), /Update rejected/);
  rejectUpdate = false;
  for (const text of ["First run", "Second run"]) {
    writeFileSync(command, `#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' '${text}'\n`, { mode: 0o700 });
    await startRun(page.id);
    for (let i = 0; i < 100 && isRunning(page.id); i++) await setTimeout(10);
    assert.equal(isRunning(page.id), false);
  }
  const entries = await getCardActivity(page.id);
  assert.deepEqual(entries.map(e => e.kind === "status" ? [e.from, e.to] : e.text), [
    "Second run", ["Running", "Needs review"], ["Needs review", "Running"],
    "First run", ["Running", "Needs review"], ["In progress", "Running"],
    ["This week", "In progress"], "First comment\nSecond line",
  ]);
  const [second, first] = entries.filter(e => e.kind === "result");
  assert.notEqual(first.file, second.file);
  assert.match(savedResult(page.id, first.file).text, /First run/);
  assert.match(savedResult(page.id, second.file).text, /Second run/);

  page.properties.Status.status.name = "Running"; // Notion still says Running after an interrupted run.
  await Promise.all([getBoard(), getBoard()]);
  const interrupted = (await getCardActivity(page.id)).slice(0, 2);
  assert.match(interrupted[0].text, /Run interrupted/);
  assert.deepEqual([interrupted[1].from, interrupted[1].to], ["Running", "Waiting"]);
});

test("cancelling a board run kills its process group, records the transition, and preserves partial output", { skip: process.platform === "win32", timeout: 5000 }, async t => {
  const { command, config, dir } = useBoardConfig(t);
  writeFileSync(process.env.COMMAND_CENTER_CONFIG, JSON.stringify(config));
  writeFileSync(command, "#!/bin/sh\ncat >/dev/null\nprintf '## Partial output\\n'\nsleep 10 &\necho \"$!\" > ready\nwait\n", { mode: 0o700 });
  const page = {
    id: "cancel123-aabb",
    parent: { data_source_id: config.board.notion.tasks },
    last_edited_time: new Date().toISOString(),
    properties: {
      Name: { title: [{ plain_text: "Cancellable agent" }] },
      Agent: { select: { name: "Claude Code" } },
      Status: { status: { name: "This week" } },
    },
  };
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith(`/pages/${page.id}`)) {
      if (init.method === "PATCH") Object.assign(page.properties, JSON.parse(init.body).properties);
      return Response.json(page);
    }
    return Response.json({ results: url.includes(config.board.notion.tasks) ? [page] : [], has_more: false });
  });
  const ready = join(dir, "ready");
  await startRun(page.id);
  for (let i = 0; i < 100 && !existsSync(ready); i++) await setTimeout(10);
  assert.ok(existsSync(ready));
  assert.equal((await getBoard()).cards.find(c => c.id === page.id).canCancelRun, true);
  assert.equal(await cancelRun(page.id), true);
  assert.equal(await cancelRun(page.id), false);
  assert.equal(isRunning(page.id), false);
  assert.equal(page.properties.Status.status.name, "Waiting");
  const [result, transition] = await getCardActivity(page.id);
  assert.equal(result.text, "Run cancelled.");
  assert.deepEqual([transition.from, transition.to], ["Running", "Waiting"]);
  const [run] = listBoardRuns(false);
  assert.deepEqual([run.file, run.title, run.agent, run.status], [result.file, "Cancellable agent", "Claude Code", "cancelled"]);
  assert.ok(Date.parse(run.started) <= Date.parse(run.finished));
  assert.match(boardRunOutput(run.file, false), /Run cancelled\.\n\n## Partial output/);
});

test("application activity uses stored IDs through sheet sorts, edits and identical applications", async t => {
  const { dir, config } = useBoardConfig(t);
  config.sheet = { spreadsheetId: "test-sheet" };
  config.board.apps = { tab: "Apps" };
  writeFileSync(process.env.COMMAND_CENTER_CONFIG, JSON.stringify(config));
  const token = join(dir, "token.json");
  writeFileSync(token, JSON.stringify({ client_id: "stub", refresh_token: "stub" }));
  const previous = process.env.GOOGLE_TOKEN_PATH;
  process.env.GOOGLE_TOKEN_PATH = token;
  t.after(() => {
    if (previous === undefined) delete process.env.GOOGLE_TOKEN_PATH;
    else process.env.GOOGLE_TOKEN_PATH = previous;
  });
  const header = ["Company", "Role", "Status", "Update", "Applied"];
  header[25] = "Unrelated data";
  const first = ["Example Inc.", "Engineer", "Recruiter Screen", "", "1/1/2024"];
  const second = ["Other Inc.", "Engineer", "Pending"];
  const third = [...second];
  let rows = [first, second, third];
  let columnCount = 26;
  let assignments = 0;
  let readsUntilSort = 0;
  let failVerification = false;
  const legacyKey = row => `app:${createHash("sha256").update(JSON.stringify(["test-sheet", "Apps", row[0], row[1], row[4] || ""])).digest("hex")}`;
  recordActivity(legacyKey(first), false, { kind: "comment", text: "Old but attributable" });
  recordActivity(legacyKey(second), false, { kind: "comment", text: "Old and ambiguous" });
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "stub", expires_in: 3600 });
    if (url.includes("/test-sheet?")) {
      assert.equal(new URL(url).searchParams.get("ranges"), "'Apps'");
      return Response.json({ sheets: [{ properties: { title: "Apps", sheetId: 1, gridProperties: { columnCount } } }] });
    }
    if (url.endsWith("/test-sheet:batchUpdate")) {
      assert.deepEqual(JSON.parse(init.body).requests, [{ appendDimension: { sheetId: 1, dimension: "COLUMNS", length: 1 } }]);
      columnCount++;
      return Response.json({});
    }
    if (url.endsWith("/values:batchUpdate")) {
      const { data } = JSON.parse(init.body);
      if (data[0].range.includes("!AA")) {
        assert.equal(columnCount, 27);
        assignments++;
        for (const { range, values: [[value]] } of data) {
          const index = Number(range.split("!AA")[1]) - 1;
          (index === 0 ? header : rows[index - 1])[26] = value;
        }
        if (assignments === 1) failVerification = true;
      } else {
        assert.equal(data[0].range, "'Apps'!C4");
        assert.equal(data[1].range, "'Apps'!D4");
        rows[2][2] = data[0].values[0][0];
        rows[2][3] = data[1].values[0][0];
      }
      return Response.json({});
    }
    assert.ok(url.endsWith(encodeURIComponent("'Apps'!1:2000")));
    if (failVerification) {
      failVerification = false;
      return new Response("Verification unavailable", { status: 503 });
    }
    const response = Response.json({ values: [header, ...rows].map(row => Array.from(row, cell => cell ?? "")) });
    if (readsUntilSort > 0 && --readsUntilSort === 0) rows = [rows.at(-1), ...rows.slice(0, -1)];
    return response;
  });
  await assert.rejects(getAppCards(config), /Sheets API 503/);
  const [cards, repeated] = await Promise.all([getAppCards(config), getAppCards(config)]);
  const [firstId, secondId, thirdId] = cards.map(card => card.id);
  assert.deepEqual(repeated.map(card => card.id), [firstId, secondId, thirdId]);
  assert.equal(header[26], "Application ID");
  assert.equal(assignments, 1);
  assert.notEqual(secondId, thirdId);
  assert.deepEqual(await getCardActivity(secondId), []);
  assert.deepEqual(await getCardActivity(thirdId), []);
  rows = [third, second, first];
  await addCardComment(firstId, "Ask about remote work");
  await moveCard(firstId, null, "HM Interview");
  assert.equal(first[2], "HM Interview");
  first[1] = "Senior Engineer";
  first[4] = "2/1/2024";
  assert.equal((await getAppCards(config)).at(-1).id, firstId);
  await addCardComment(secondId, "Only on the second application");
  assert.deepEqual(await getCardActivity(thirdId), []);
  const [status, comment, migrated] = await getCardActivity(firstId);
  assert.deepEqual([status.from, status.to, comment.text, migrated.text], ["Recruiter Screen", "HM Interview", "Ask about remote work", "Old but attributable"]);
  await assert.rejects(addCardComment("app:2", "Stale browser"), /No application card found/);
  assert.equal(assignments, 1, "existing IDs are reused");
  const previousTZ = process.env.TZ;
  process.env.TZ = "UTC";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-03-09T06:30:00Z") });
  try {
    await moveCard(firstId, null, "Rejected");
    assert.equal(first[3], "03/08");
    const closed = (await getAppCards(config)).find(card => card.id === firstId);
    assert.equal(cardCycle(closed, Date.now(), config.timezone).start, "2026-03-02");
  } finally {
    t.mock.timers.reset();
    if (previousTZ === undefined) delete process.env.TZ;
    else process.env.TZ = previousTZ;
  }
  const added = ["New application", "Engineer", "Pending"];
  rows.push(added);
  const originalIds = [first, second, third].map(row => row[26]);
  readsUntilSort = 2; // The rows move after initialization reads them, but before it writes.
  await getAppCards(config);
  assert.ok(added[26]);
  assert.deepEqual([first, second, third].map(row => row[26]), originalIds);
  assert.equal(assignments, 2, "new rows get IDs without replacing existing ones");
});

test("application closures use the board calendar for Done visibility and velocity", async t => {
  const { dir, config } = useBoardConfig(t);
  config.sheet = { spreadsheetId: "cycle-sheet" };
  config.board.apps = { tab: "Apps", closedDays: 1 };
  const token = join(dir, "token.json");
  writeFileSync(token, JSON.stringify({ client_id: "stub", refresh_token: "stub" }));
  for (const [key, value] of Object.entries({ GOOGLE_TOKEN_PATH: token, TZ: "UTC" })) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
  }
  const header = ["Company", "Role", "Status", "Update", "Application ID", "Applied"];
  const row = ["Example Inc.", "Engineer", "Recruiter Screen", "", "app-1"];
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "stub", expires_in: 3600 });
    if (url.startsWith("https://api.notion.com/")) return Response.json({ results: [] });
    if (url.endsWith("/values:batchUpdate")) {
      const { data } = JSON.parse(init.body);
      [row[2], row[3]] = data.map(item => item.values[0][0]);
      return Response.json({});
    }
    assert.ok(url.endsWith(encodeURIComponent("'Apps'!1:2000")));
    return Response.json({ values: [header, row] });
  });
  const cases = [
    { timezone: "America/Los_Angeles", now: "2026-03-09T06:30:00Z", date: "03/08", cycle: "2026-03-02" },
    { timezone: "Asia/Tokyo", now: "2026-12-31T15:30:00Z", date: "01/01", cycle: "2026-12-28" },
  ];
  for (const { timezone, now, date, cycle } of cases) {
    await t.test(timezone, async sub => {
      config.timezone = timezone;
      row[2] = "Recruiter Screen";
      row[3] = "";
      writeFileSync(process.env.COMMAND_CENTER_CONFIG, JSON.stringify(config));
      sub.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
      const [app] = await getAppCards(config);
      await moveCard(app.id, null, "Rejected");
      assert.equal(row[3], date);
      const board = await getBoard({ includePullRequests: false });
      assert.equal(board.velocity.find(item => item.start === cycle)?.done, 1, "the closure counts in its board cycle");
      assert.equal(board.cards.find(card => card.id === app.id)?.column, "done", "the closure is still visible in Done");
    });
  }
  await t.test("a yearless leap day still ages out a Pending application in a non-leap year", async () => {
    config.timezone = "America/Los_Angeles";
    row[2] = "Pending";
    row[3] = "";
    row[5] = "02/29";
    assert.deepEqual(await getAppCards(config, Date.parse("2026-04-15T12:00:00Z")), []);
    const [recent] = await getAppCards(config, Date.parse("2026-03-03T12:00:00Z"));
    assert.equal(recent?.column, "waiting");
    assert.equal(recent.createdAt, "2026-03-01");
  });
});
