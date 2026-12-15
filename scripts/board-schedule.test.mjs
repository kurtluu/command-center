import assert from "node:assert/strict";
import { test } from "node:test";
import { compareWeekCards, scheduleError, scheduleLabel } from "../src/lib/board-shared.ts";
import { createCard, editCard, getBoard } from "../src/lib/board.ts";

function useBoardConfig(t, notionToken) {
  const token = process.env.NOTION_TOKEN;
  const config = process.env.COMMAND_CENTER_CONFIG;
  t.after(() => {
    if (token === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = token;
    if (config === undefined) delete process.env.COMMAND_CENTER_CONFIG;
    else process.env.COMMAND_CENTER_CONFIG = config;
  });
  if (notionToken === undefined) delete process.env.NOTION_TOKEN;
  else process.env.NOTION_TOKEN = notionToken;
  process.env.COMMAND_CENTER_CONFIG = "config/command-center.example.json";
}

test("cards label their start and end dates and times", () => {
  assert.equal(scheduleLabel(), null);
  assert.equal(scheduleLabel("2026-12-16"), "Starts 12/16");
  assert.equal(scheduleLabel("2026-12-16T09:00"), "Starts 12/16 9 AM");
  assert.equal(scheduleLabel("2026-12-16T09:00", "2026-12-16T11:30"), "12/16 9 AM – 11:30 AM");
  assert.equal(scheduleLabel("2026-12-16T23:00", "2026-12-17T00:15"), "12/16 11 PM – 12/17 12:15 AM");
  assert.equal(scheduleLabel("2026-12-16", "2026-12-18"), "12/16 – 12/18");
  assert.equal(scheduleLabel("2026-12-16", "2026-12-16"), "12/16");
});

test("start and end must be real, ordered and both timed or both dates", () => {
  assert.equal(scheduleError("2026-12-16T09:00", "2026-12-16T10:00"), null);
  assert.equal(scheduleError("2026-12-16", null), null);
  assert.equal(scheduleError(undefined, undefined), null);
  assert.match(scheduleError("2026-12-16T24:00", null), /Start/);
  assert.match(scheduleError("2026-02-30", null), /Start/);
  assert.match(scheduleError(null, "2026-12-16"), /start before an end/);
  assert.match(scheduleError("2026-12-16T09:00", "2026-12-17"), /both start and end a time/);
  assert.match(scheduleError("2026-12-16T09:00", "2026-12-16T08:00"), /before start/);
});

test("This week breaks priority and due ties by the earliest start", () => {
  const cards = [
    { id: "unscheduled", sort: 1, priority: "High" },
    { id: "later", sort: 2, priority: "High", start: "2026-12-17T09:00" },
    { id: "sooner", sort: 3, priority: "High", start: "2026-12-16T15:00" },
  ];
  assert.deepEqual(cards.sort(compareWeekCards).map(c => c.id), ["sooner", "later", "unscheduled"]);
});

test("sample cards keep, change and clear their start and end", async t => {
  useBoardConfig(t);
  await createCard({ title: "Schedule me", column: "week", start: "2026-12-16T09:00", end: "2026-12-16T10:30" });
  const { id } = (await getBoard()).cards.find(c => c.title === "Schedule me");
  const find = async () => (await getBoard()).cards.find(c => c.id === id);
  assert.deepEqual(await find().then(c => [c.start, c.end]), ["2026-12-16T09:00", "2026-12-16T10:30"]);

  await editCard(id, { title: "Schedule me" });
  assert.deepEqual(await find().then(c => [c.start, c.end]), ["2026-12-16T09:00", "2026-12-16T10:30"]);
  await editCard(id, { start: "2026-12-17", end: "2026-12-19" });
  assert.deepEqual(await find().then(c => [c.start, c.end]), ["2026-12-17", "2026-12-19"]);
  await editCard(id, { start: null, end: null });
  assert.deepEqual(await find().then(c => [c.start, c.end]), [undefined, undefined]);

  await assert.rejects(editCard(id, { start: "2026-12-17" }), /together/);
  await assert.rejects(editCard(id, { start: "2026-12-17", end: "2026-12-16" }), /before start/);
  await assert.rejects(createCard({ title: "Bad", end: "2026-12-16" }), /start before an end/);
});

test("Notion tasks read and write the Schedule property in the board's time zone", async t => {
  useBoardConfig(t, "stub-notion-token");
  const writes = [];
  const task = {
    id: "test-task", url: "https://notion.so/test-task", last_edited_time: "2026-12-15T10:00:00.000Z",
    parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
    properties: {
      Name: { title: [{ plain_text: "Ship it" }] }, Status: { status: { name: "This week" } },
      Schedule: { date: { start: "2026-12-16T17:00:00.000+00:00", end: "2026-12-16T18:30:00.000+00:00", time_zone: null } },
    },
  };
  const other = {
    ...task, id: "dated-task",
    properties: { ...task.properties, Schedule: { date: { start: "2026-12-16", end: "2026-12-18", time_zone: null } } },
  };
  const zoned = {
    ...task, id: "zoned-task",
    properties: { ...task.properties, Schedule: { date: { start: "2026-12-16T12:00:00.000", end: null, time_zone: "America/New_York" } } },
  };
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith("/data_sources/YOUR_TASKS_DATA_SOURCE_ID/query")) return Response.json({ results: [task, other, zoned], has_more: false });
    if (url.endsWith("/query")) return Response.json({ results: [], has_more: false });
    if (url === "https://api.notion.com/v1/pages") { writes.push(JSON.parse(init.body).properties); return Response.json(task); }
    if (url === "https://api.notion.com/v1/pages/test-task") {
      if (init.method === "PATCH") writes.push(JSON.parse(init.body).properties);
      return Response.json(task);
    }
    return new Response("not found", { status: 404 });
  });

  const cards = (await getBoard()).cards;
  const span = id => { const c = cards.find(x => x.id === id); return [c.start, c.end]; };
  assert.deepEqual(span("test-task"), ["2026-12-16T09:00", "2026-12-16T10:30"]);
  assert.deepEqual(span("dated-task"), ["2026-12-16", "2026-12-18"]);
  assert.deepEqual(span("zoned-task"), ["2026-12-16T09:00", undefined]);

  await createCard({ title: "New", column: "week", start: "2026-12-16T09:00", end: "2026-12-16T10:00" });
  await editCard(task.id, { start: "2026-12-17", end: "2026-12-18" });
  await editCard(task.id, { start: null, end: null });
  await editCard(task.id, { title: "Ship it now" });
  assert.deepEqual(writes.map(w => w.Schedule), [
    { date: { start: "2026-12-16T09:00:00", end: "2026-12-16T10:00:00", time_zone: "America/Los_Angeles" } },
    { date: { start: "2026-12-17", end: "2026-12-18", time_zone: null } },
    { date: null },
    undefined,
  ]);
});
