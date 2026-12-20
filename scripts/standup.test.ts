import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { decide, evaluateAlerts, type Alert, type LogEntry } from "../src/lib/alerts.ts";
import { INTERRUPTED } from "../src/lib/board-notion.ts";
import { sampleBoard } from "../src/lib/board-sample.ts";
import { loadConfig } from "../src/lib/config.ts";
import { running } from "../src/lib/run-state.ts";
import { buildStandupDigest, findStalledCards, formatStandupDigest, type StandupCard } from "../src/lib/standup.ts";
import type { AppConfig } from "../src/lib/types.ts";

const tz = "America/Los_Angeles";
const now = Date.parse("2026-03-09T16:00:00Z");
const day = 86_400_000;
const card = (id: string, fields: Partial<StandupCard> = {}): StandupCard =>
  ({ id, title: id, column: "doing", lastEditedAt: now, ...fields });

test("finds stalled active cards and orders them by overdue days, interruption, priority and idle days", () => {
  const cards = [
    card("fresh", { lastEditedAt: now - 2 * day + 1 }),
    card("today", { due: "2026-03-09" }),
    card("done", { column: "done", due: "2026-03-01" }),
    card("backlog", { column: "backlog", due: "2026-03-01" }),
    card("week-fresh", { column: "week", lastEditedAt: now - 4 * day }),
    card("unknown", { due: "2026-02-30", lastEditedAt: NaN }),
    card("none", { column: "week", lastEditedAt: now - 5 * day }),
    card("low", { lastEditedAt: now - 3 * day, priority: "Low" }),
    card("high", { column: "waiting", lastEditedAt: now - 2 * day, priority: "High" }),
    card("older high", { lastEditedAt: now - 4 * day, priority: "High" }),
    card("medium", { lastEditedAt: now - 4 * day, priority: "Medium" }),
    card("interrupted", { interrupted: true, lastEditedAt: NaN }),
    card("overdue once", { due: "2026-03-08", priority: "High", interrupted: true }),
    card("overdue twice", { due: "2026-03-07" }),
  ];
  assert.deepEqual(findStalledCards(cards, now, tz).map(c => [c.id, c.reason]), [
    ["overdue twice", "overdue by 2 days"], ["overdue once", "overdue by 1 day"],
    ["interrupted", "run interrupted"], ["older high", "idle for 4 days"], ["high", "idle for 2 days"],
    ["medium", "idle for 4 days"], ["low", "idle for 3 days"], ["none", "idle for 5 days"],
  ]);
  assert.deepEqual(findStalledCards([cards[0]], now, tz, { staleDays: { doing: 1 } }).map(c => c.id), ["fresh"]);
  assert.deepEqual(findStalledCards([card("still today", { due: "2026-03-08" })], Date.parse("2026-03-09T06:59:00Z"), tz), []);
});

test("formats a short local-date digest and omits empty digests", () => {
  assert.equal(formatStandupDigest([], now, tz), null);
  const stalled = findStalledCards([
    card("Send notes", { due: "2026-03-08", priority: "High" }),
    card("Review outline", { column: "waiting", interrupted: true }),
  ], now, tz);
  assert.equal(formatStandupDigest(stalled, now, tz, 1), [
    "Morning standup (Mon, Mar 9): 2 stalled cards",
    "- [In progress] Send notes — overdue by 1 day (High)",
    "+1 more on the board",
  ].join("\n"));
  assert.equal(formatStandupDigest(stalled.slice(1), now, tz), [
    "Morning standup (Mon, Mar 9): 1 stalled card",
    "- [Waiting / Needs review] Review outline — run interrupted",
  ].join("\n"));
});

function notionConfig(t: TestContext): AppConfig {
  const previous = process.env.NOTION_TOKEN;
  process.env.NOTION_TOKEN = "test-token";
  t.after(() => {
    if (previous === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = previous;
  });
  const base = loadConfig();
  return {
    ...base, timezone: tz, board: { ...base.board, notion: { tasks: "test-tasks", projects: "test-projects" } },
    alerts: { pace: false, bedtime: false },
  };
}

function notionCard(id: string, status: string, result = "") {
  return {
    id, last_edited_time: new Date(now).toISOString(),
    properties: {
      Name: { title: [{ plain_text: `${id}\nsubtitle` }] },
      Status: { status: { name: status } },
      Priority: { select: { name: " high " } },
      Result: { rich_text: [{ plain_text: result }] },
    },
  };
}

test("queries Notion read-only and distinguishes active runs from interrupted ones", async t => {
  const config = notionConfig(t);
  running.set("live run", now);
  t.after(() => running.delete("live run"));
  const fetch = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.notion.com/v1/data_sources/test-tasks/query");
    assert.equal(init.method, "POST");
    return Response.json({ results: [notionCard("live run", "Running"), notionCard("lost run", "Running")], has_more: false });
  });
  const digest = await buildStandupDigest(now, config);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(digest.date, "2026-03-09");
  assert.equal(digest.count, 1);
  assert.deepEqual(digest.stalled.map(c => [c.id, c.title, c.priority, c.interrupted]), [["lost run", "lost run", "High", true]]);
});

test("a recently edited Waiting card retains its interruption reason after board reconciliation", async t => {
  const config = notionConfig(t);
  t.mock.method(globalThis, "fetch", async () => Response.json({
    results: [
      notionCard("reconciled run", "Waiting", INTERRUPTED),
      notionCard("ordinary waiting card", "Waiting", "Waiting for feedback"),
    ],
    has_more: false,
  }));
  const { stalled } = await buildStandupDigest(now, config);
  assert.deepEqual(stalled.map(c => [c.id, c.column, c.reason, c.idleDays]), [
    ["reconciled run", "waiting", "run interrupted", 0],
  ]);
});

test("out-of-process previews preserve saved interruptions but do not infer them from Running", async t => {
  const config = notionConfig(t);
  const active = notionCard("active", "Running");
  const overdue = notionCard("overdue", "Running");
  t.mock.method(globalThis, "fetch", async () => Response.json({
    results: [
      active,
      { ...overdue, properties: { ...overdue.properties, Due: { date: { start: "2026-03-08" } } } },
      notionCard("reconciled", "Waiting", INTERRUPTED),
    ],
    has_more: false,
  }));
  const { stalled } = await buildStandupDigest(now, config, { inProcess: false });
  assert.deepEqual(stalled.map(c => [c.id, c.column, c.interrupted, c.reason]), [
    ["overdue", "doing", false, "overdue by 1 day"],
    ["reconciled", "waiting", true, "run interrupted"],
  ]);
});

test("alerts only in the local morning window, dedupe without spending budget, and respect mute and snooze", async t => {
  const config = notionConfig(t);
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ results: [notionCard("lost run", "Running")], has_more: false }));
  assert.deepEqual(await evaluateAlerts(now - 1, config), []);
  assert.deepEqual(await evaluateAlerts(now + 3 * 3_600_000, config), []);
  assert.deepEqual(await evaluateAlerts(now, { ...config, alerts: { ...config.alerts, standup: false } }), []);
  assert.equal(fetch.mock.callCount(), 0);
  const [alert] = await evaluateAlerts(now, config);
  assert.equal(alert?.key, "standup:2026-03-09");
  assert.equal(alert.budgeted, false);
  assert.equal((await evaluateAlerts(now + day, config))[0]?.key, "standup:2026-03-10");
  const logged: LogEntry = { at: now, key: alert.key, rule: alert.rule, status: "sent", text: alert.text };
  assert.equal(decide([alert], [logged], now, config)[0]?.reason, "already sent");
  assert.equal(decide([alert], [], now, config, now + 1)[0]?.reason, "snoozed");
  assert.equal(decide([alert], [], now, { ...config, alerts: { muted: ["standup"] } })[0]?.reason, "muted");
  assert.equal(decide([alert], [], now, { ...config, alerts: { weeklyBudget: 0 } })[0]?.action, "send");
  const pace: Alert = { key: "pace:test", id: "pace", rule: "pace", budgeted: true, text: "pace" };
  const budget = { ...config, alerts: { weeklyBudget: 1, quietHours: ["00:00", "00:00"] as [string, string] } };
  assert.equal(decide([pace], [logged], now, budget)[0]?.action, "send");
  assert.deepEqual(decide([alert, pace], [], now, budget).map(d => d.action), ["send", "send"]);
});

test("scheduled standup skips sample cards when the Notion token or tasks source is missing", async t => {
  const config = notionConfig(t);
  const id = await sampleBoard.add({ title: "Fictional overdue card", column: "doing", due: "2026-03-08" });
  t.after(() => sampleBoard.remove(id));
  const { board } = config;
  assert.ok(board);
  assert.deepEqual(await evaluateAlerts(now, { ...config, board: { ...board, notion: { ...board.notion, tasks: "" } } }), []);
  delete process.env.NOTION_TOKEN;
  assert.ok((await buildStandupDigest(now, config)).stalled.some(c => c.id === id));
  assert.deepEqual(await evaluateAlerts(now, config), []);
});

test("empty Notion results send nothing, and a query failure is not presented as an empty board", async t => {
  const config = notionConfig(t);
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ results: [], has_more: false }));
  assert.deepEqual(await buildStandupDigest(now, config), { date: "2026-03-09", count: 0, stalled: [], text: null });
  assert.deepEqual(await evaluateAlerts(now, config), []);
  fetch.mock.mockImplementation(async () => Response.json({ message: "Unavailable" }, { status: 503 }));
  await assert.rejects(buildStandupDigest(now, config), /Notion 503: Unavailable/);
  const logError = t.mock.method(console, "error", () => {});
  assert.deepEqual(await evaluateAlerts(now, config), []);
  assert.equal(logError.mock.calls[0]?.arguments[0], "[alerts] standup check failed:");
});
