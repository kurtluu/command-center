import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recordTransition } from "../src/lib/board-activity.ts";
import { formatCycleDays, parseInsightWeeks, summarizeBoardInsights } from "../src/lib/board-insights-shared.ts";
import { extractCardCycle, getBoardInsights } from "../src/lib/board-insights.ts";
import { createCard, deleteCard, moveCard } from "../src/lib/board.ts";

function useBoardEnv(t, notionToken) {
  const token = process.env.NOTION_TOKEN;
  const config = process.env.COMMAND_CENTER_CONFIG;
  const actDir = process.env.COMMAND_CENTER_ACTIVITY_DIR;
  const tempDir = mkdtempSync(join(tmpdir(), "cc-insights-"));
  t.after(() => {
    if (token === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = token;
    if (config === undefined) delete process.env.COMMAND_CENTER_CONFIG;
    else process.env.COMMAND_CENTER_CONFIG = config;
    if (actDir === undefined) delete process.env.COMMAND_CENTER_ACTIVITY_DIR;
    else process.env.COMMAND_CENTER_ACTIVITY_DIR = actDir;
    rmSync(tempDir, { recursive: true, force: true });
  });
  if (notionToken === undefined) delete process.env.NOTION_TOKEN;
  else process.env.NOTION_TOKEN = notionToken;
  process.env.COMMAND_CENTER_CONFIG = "config/command-center.example.json";
  process.env.COMMAND_CENTER_ACTIVITY_DIR = tempDir;
}

test("extractCardCycle prefers In progress -> Done transitions and falls back to createdAt", () => {
  const tz = "America/Los_Angeles";
  const fromStarted = extractCardCycle(
    [
      { id: "3", at: "2026-12-18T18:00:00.000Z", kind: "status", from: "Waiting", to: "Done" },
      { id: "2", at: "2026-12-17T18:00:00.000Z", kind: "status", from: "In progress", to: "Waiting" },
      { id: "1", at: "2026-12-16T06:00:00.000Z", kind: "status", from: "This week", to: "In progress" },
    ],
    { createdAt: "2026-12-10T00:00:00.000Z", timezone: tz },
  );
  assert.equal(fromStarted.cycleBasis, "started");
  assert.equal(fromStarted.startedAt, "2026-12-16T06:00:00.000Z");
  assert.equal(fromStarted.completedAt, "2026-12-18T18:00:00.000Z");
  assert.equal(fromStarted.cycleDays, 2.5);

  const fromCreated = extractCardCycle([], {
    completedDate: "2026-12-18",
    createdAt: "2026-12-16T20:00:00.000Z",
    timezone: tz,
  });
  assert.equal(fromCreated.cycleBasis, "created");
  assert.equal(fromCreated.cycleDays, 2);

  const timedCompletion = extractCardCycle([], {
    completedDate: "2026-12-21T01:30:00.000Z",
    createdAt: "2026-12-20T01:30:00.000Z",
    timezone: tz,
  });
  assert.equal(timedCompletion.completedAt, "2026-12-21T01:30:00.000Z");
  assert.equal(timedCompletion.cycleDays, 1);

  const offsetlessTimed = extractCardCycle([], {
    completedDate: "2026-12-20T17:30:00",
    createdAt: "2026-12-20T01:30:00.000Z",
    timezone: tz,
  });
  assert.equal(offsetlessTimed.completedAt, "2026-12-21T01:30:00.000Z");
  assert.equal(offsetlessTimed.cycleDays, 1);

  const createdInProgress = extractCardCycle(
    [
      { id: "1", at: "2026-12-17T00:00:00.000Z", kind: "status", from: "In progress", to: "Waiting" },
      { id: "2", at: "2026-12-18T00:00:00.000Z", kind: "status", from: "Waiting", to: "Done" },
    ],
    { createdAt: "2026-12-14T00:00:00.000Z", timezone: tz },
  );
  assert.equal(createdInProgress.cycleBasis, "created");
  assert.equal(createdInProgress.cycleDays, 4);

  const afternoonSameDay = extractCardCycle([], {
    completedDate: "2026-12-20",
    createdAt: "2026-12-20T23:00:00.000Z",
    lastEditedAt: "2026-12-20T23:00:00.000Z",
    timezone: tz,
  });
  assert.equal(afternoonSameDay.completedAt, "2026-12-20T23:00:00.000Z");
  assert.equal(afternoonSameDay.cycleBasis, "created");
  assert.equal(afternoonSameDay.cycleDays, 0);
});

test("summarizeBoardInsights computes weekly throughput, cycle time, WIP, and column points", () => {
  const tz = "America/Los_Angeles";
  // Saturday Dec 19, 2026 PST -> current week starts Monday Dec 14, 2026
  const nowMs = Date.parse("2026-12-19T20:00:00.000Z");
  const completed = [
    { id: "c1", title: "Done this week A", source: "task", area: "Side Projects", projectId: "p-cc", estimate: 5, completedAt: "2026-12-16T20:00:00.000Z", startedAt: "2026-12-14T20:00:00.000Z", cycleDays: 2, cycleBasis: "started" },
    { id: "c2", title: "Done this week B", source: "agent", area: "Side Projects", projectId: "p-cc", estimate: 3, completedAt: "2026-12-18T20:00:00.000Z", startedAt: "2026-12-17T20:00:00.000Z", cycleDays: 1, cycleBasis: "started" },
    { id: "c3", title: "Done last week", source: "task", area: "Job Search", projectId: null, estimate: 8, completedAt: "2026-12-10T20:00:00.000Z", startedAt: "2026-12-06T20:00:00.000Z", cycleDays: 4, cycleBasis: "created" },
    { id: "c-old", title: "Too old for 4w", source: "task", area: "Personal", projectId: null, estimate: 2, completedAt: "2026-10-01T20:00:00.000Z", startedAt: "2026-09-30T20:00:00.000Z", cycleDays: 1, cycleBasis: "started" },
  ];
  const boardCards = [
    { id: "b1", source: "task", title: "WIP 1", column: "doing", status: "In progress", area: "Side Projects", projectId: "p-cc", estimate: 5, sort: 1 },
    { id: "b2", source: "agent", title: "WIP 2", column: "waiting", status: "Waiting", area: "Side Projects", projectId: "p-cc", estimate: 2, sort: 2 },
    { id: "b3", source: "task", title: "Backlog", column: "backlog", status: "To-Do's", area: "Personal", projectId: null, sort: 3 },
    { id: "b4", source: "app", title: "App", column: "doing", status: "HM Interview", area: "Job Search", projectId: null, sort: 4 },
  ];

  const summary = summarizeBoardInsights(completed, boardCards, 4, tz, nowMs);
  assert.equal(summary.weeks.length, 4);
  assert.equal(summary.completedCards, 3);
  assert.equal(summary.completedPoints, 16);
  assert.equal(summary.avgCardsPerWeek, 0.8);
  assert.equal(summary.avgPointsPerWeek, 4);
  assert.equal(summary.medianCycleDays, 2);
  assert.equal(summary.avgCycleDays, 2.33);
  assert.equal(summary.startedCycleCount, 2);
  assert.equal(summary.totalCycleCount, 3);
  assert.equal(summary.wipCards, 3);
  assert.equal(summary.wipPoints, 7);
  assert.deepEqual(summary.estimatedRatio, { estimated: 2, total: 3 });

  const latestWeek = summary.weeks[3];
  assert.equal(latestWeek.weekStart, "2026-12-14");
  assert.equal(latestWeek.cards, 2);
  assert.equal(latestWeek.points, 8);
  assert.equal(latestWeek.medianCycleDays, 1.5);

  const doingCol = summary.columns.find(c => c.id === "doing");
  assert.deepEqual({ cards: doingCol.cards, points: doingCol.points }, { cards: 2, points: 5 });

  assert.equal(parseInsightWeeks("12"), 12);
  assert.equal(parseInsightWeeks("99"), 8);
  assert.equal(formatCycleDays(0.02), "29m");
  assert.equal(formatCycleDays(0.5), "12h");
  assert.equal(formatCycleDays(2.34), "2.3d");
});

test("getBoardInsights in sample mode reflects cards moved to Done during the session", async t => {
  useBoardEnv(t);
  const id = await createCard({ title: "Live sample completion", column: "doing", area: "Side Projects", estimate: 5 });
  t.after(() => deleteCard(id).catch(() => {}));
  await moveCard(id, "done");

  const payload = await getBoardInsights(8);
  assert.equal(payload.source, "sample");
  assert.equal(payload.weeks, 8);
  const found = payload.completed.find(c => c.id === id);
  assert.ok(found, "expected newly completed sample card in insights");
  assert.equal(found.estimate, 5);
  assert.equal(found.title, "Live sample completion");
  assert.equal(found.cycleDays, null);

  const doneId = await createCard({ title: "Created directly in Done", column: "done", area: "Side Projects", estimate: 2 });
  t.after(() => deleteCard(doneId).catch(() => {}));
  const afterDoneCreate = await getBoardInsights(8);
  const directDone = afterDoneCreate.completed.find(c => c.id === doneId);
  assert.ok(directDone, "expected card created directly in Done in insights");
  assert.equal(directDone.cycleDays, 0);
  assert.ok(Math.abs(Date.now() - Date.parse(directDone.completedAt)) < 60_000);
});

test("getBoardInsights queries Notion strictly read-only and uses recorded transitions", async t => {
  useBoardEnv(t, "stub-notion-token");
  const pageId = "done-page-1";
  const activityKey = pageId.replaceAll("-", "").toLowerCase();
  recordTransition(activityKey, false, "This week", "In progress", undefined, "2026-12-15T18:00:00.000Z");
  recordTransition(activityKey, false, "In progress", "Done", undefined, "2026-12-17T18:00:00.000Z");

  const methods = [];
  const project = {
    id: "proj-1", url: "https://notion.so/proj-1", last_edited_time: "2026-12-15T00:00:00.000Z", created_time: "2026-12-01T00:00:00.000Z",
    properties: { Name: { title: [{ plain_text: "Command Center" }] }, Area: { select: { name: "Side Projects" } } },
  };
  const doneTask = {
    id: pageId, url: "https://notion.so/done-page-1",
    created_time: "2026-12-10T10:00:00.000Z",
    last_edited_time: "2026-12-17T18:05:00.000Z",
    properties: {
      Name: { title: [{ plain_text: "Insights view" }] },
      Status: { status: { name: "Done" } },
      "Linked project": { relation: [{ id: "proj-1" }] },
      Estimate: { number: 5 },
      Completed: { date: { start: "2026-12-17" } },
    },
  };
  t.mock.method(globalThis, "fetch", (url, init) => {
    methods.push(`${init.method} ${url}`);
    if (url.endsWith("/data_sources/YOUR_TASKS_DATA_SOURCE_ID/query")) return Response.json({ results: [doneTask], has_more: false });
    if (url.endsWith("/query")) return Response.json({ results: [project], has_more: false });
    return new Response("unexpected call", { status: 500 });
  });

  const payload = await getBoardInsights(8, Date.parse("2026-12-19T20:00:00.000Z"));
  assert.equal(payload.source, "notion");
  assert.equal(payload.completed.length, 1);
  assert.deepEqual({
    id: payload.completed[0].id,
    title: payload.completed[0].title,
    area: payload.completed[0].area,
    projectId: payload.completed[0].projectId,
    estimate: payload.completed[0].estimate,
    cycleDays: payload.completed[0].cycleDays,
    cycleBasis: payload.completed[0].cycleBasis,
  }, {
    id: pageId,
    title: "Insights view",
    area: "Side Projects",
    projectId: "proj-1",
    estimate: 5,
    cycleDays: 2,
    cycleBasis: "started",
  });
  assert.ok(methods.every(m => m.includes("/query")), `expected read-only queries, got: ${methods.join(", ")}`);
});
