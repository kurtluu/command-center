import assert from "node:assert/strict";
import { test } from "node:test";
import { createCard, getBoard, moveCard } from "../src/lib/board.ts";
import { cardCycle, cycleHistorySince, cycleLabel, cycleVelocity } from "../src/lib/cycles.ts";
import { loadConfig } from "../src/lib/config.ts";

const tz = "America/Los_Angeles";
const monday = Date.parse("2026-03-09T07:00:00Z");

test("unfinished cards roll into Monday's cycle in the board timezone without changing column", () => {
  const card = { column: "waiting", createdAt: "2026-03-02T18:00:00Z" } as const;
  assert.deepEqual(cardCycle(card, monday - 1, tz), { start: "2026-03-02", carriedOver: false });
  assert.deepEqual(cardCycle(card, monday, tz), { start: "2026-03-09", carriedOver: true });
  assert.equal(card.column, "waiting");
  assert.equal(cycleLabel("2026-03-09"), "3/9 – 3/15");
  assert.deepEqual(cardCycle({ column: "backlog" }, monday, tz), { start: "2026-03-09", carriedOver: false });
});

test("velocity includes empty weeks and only counts cards with a valid completion in the window", () => {
  const done = (completedAt?: string) => ({ column: "done" as const, completedAt });
  const cards = [
    done("2026-02-01"),
    done("2026-02-02"),
    done("2026-03-09T06:59:59.999Z"),
    done("2026-03-09T07:00:00Z"),
    done("2026-03-09"),
    done("2026-03-10"),
    done("2026-02-30"),
    done(),
    { ...done("2026-03-02"), column: "doing" as const },
  ];
  assert.deepEqual(cycleVelocity(cards, monday, tz), [
    { start: "2026-02-02", done: 1 },
    { start: "2026-02-09", done: 0 },
    { start: "2026-02-16", done: 0 },
    { start: "2026-02-23", done: 0 },
    { start: "2026-03-02", done: 1 },
    { start: "2026-03-09", done: 2 },
  ]);
  assert.deepEqual(cardCycle(done(), monday, tz), { start: null, carriedOver: false });
});

test("the sample board updates velocity when a card is completed or reopened", async t => {
  t.mock.method(Date, "now", () => monday + 12 * 3_600_000);
  const token = process.env.NOTION_TOKEN;
  delete process.env.NOTION_TOKEN;
  t.after(() => { if (token !== undefined) process.env.NOTION_TOKEN = token; });
  const id = await createCard({ title: "Cycle test card", column: "doing" });
  const before = (await getBoard()).velocity.at(-1)!;
  await moveCard(id, "done", undefined, new Date(Date.now()).toISOString());
  const complete = await getBoard();
  assert.equal(complete.velocity.at(-1)?.done, before.done + 1);
  assert.equal(cardCycle(complete.cards.find(c => c.id === id)!, complete.fetchedAt, complete.timezone).start, before.start);
  await moveCard(id, "doing");
  assert.equal((await getBoard()).velocity.at(-1)?.done, before.done);
});

test("Notion history contributes to velocity without adding older Done cards to the board", async t => {
  t.mock.method(Date, "now", () => monday + 12 * 3_600_000);
  const token = process.env.NOTION_TOKEN;
  process.env.NOTION_TOKEN = "fixture";
  t.after(() => { if (token === undefined) delete process.env.NOTION_TOKEN; else process.env.NOTION_TOKEN = token; });
  const config = loadConfig();
  const query = t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) =>
    Response.json({ results: String(args[0]).includes(config.board!.notion.tasks) ? [
      { id: "old-done", last_edited_time: "2026-02-24T12:00:00Z", properties: { Status: { status: { name: "Done" } }, Completed: { date: { start: "2026-02-24" } } } },
      { id: "recent-done", last_edited_time: "2026-03-09T18:00:00Z", properties: { Status: { status: { name: "Done" } }, Completed: { date: { start: "2026-03-09" } } } },
      { id: "open-task", created_time: "2026-03-02T18:00:00Z", last_edited_time: "2026-03-02T18:00:00Z", properties: { Status: { status: { name: "This week" } } } },
    ] : [] }));
  const board = await getBoard({ includePullRequests: false });
  const taskRequest = query.mock.calls.find(call => String(call.arguments[0]).includes(config.board!.notion.tasks));
  assert.ok(taskRequest);
  assert.equal(JSON.parse(String(taskRequest.arguments[1]?.body)).filter.or[1].last_edited_time.on_or_after,
    new Date(cycleHistorySince(Date.now(), config.timezone)).toISOString());
  assert.deepEqual(board.cards.map(c => c.id), ["recent-done", "open-task"]);
  assert.equal(board.velocity.find(c => c.start === "2026-02-23")?.done, 1);
  assert.equal(board.velocity.at(-1)?.done, 1);
  assert.equal(cardCycle(board.cards[1], board.fetchedAt, board.timezone).carriedOver, true);
});
