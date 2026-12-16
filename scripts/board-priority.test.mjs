import assert from "node:assert/strict";
import { test } from "node:test";
import { compareWeekCards, isDueDate } from "../src/lib/board-shared.ts";
import { createCard, editCard, getBoard, setAgentState } from "../src/lib/board.ts";
import { EMMY_DISPATCH_CONFIRMATION, newEmmyPrMarker } from "../src/lib/emmy-pr.ts";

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

test("This week sorts by priority, then the earliest due date, then the most recent change", () => {
  const card = (id, sort, priority, due) => ({ id, sort, priority, due });
  const cards = [
    card("none-recent", 1),
    card("low", 2, "Low"),
    card("high-later", 3, "High", "2026-12-20"),
    card("due-only", 4, undefined, "2026-12-16"),
    card("high-sooner", 5, "High", "2026-12-17"),
    card("high-undated", 6, "High"),
    card("medium", 7, "Medium", "2026-12-30"),
    card("none-older", 8),
  ];
  assert.deepEqual(cards.sort(compareWeekCards).map(c => c.id),
    ["high-sooner", "high-later", "high-undated", "medium", "low", "due-only", "none-recent", "none-older"]);
});

test("due dates must be real calendar dates", () => {
  assert.ok(isDueDate("2026-12-18"));
  assert.ok(!isDueDate("2026-02-30"));
  assert.ok(!isDueDate("12/18/2026"));
  assert.ok(!isDueDate(null));
});

test("sample cards keep, change and clear their priority and due date", async t => {
  useBoardConfig(t);
  await createCard({ title: "Prioritize me", column: "week", priority: "Medium", due: "2026-12-18" });
  const { id } = (await getBoard()).cards.find(c => c.title === "Prioritize me");
  const find = async () => (await getBoard()).cards.find(c => c.id === id);
  assert.deepEqual(await find().then(c => [c.priority, c.due, c.column]), ["Medium", "2026-12-18", "week"]);

  await editCard(id, { priority: "High" });
  assert.deepEqual(await find().then(c => [c.priority, c.due]), ["High", "2026-12-18"]);
  await editCard(id, { priority: null, due: null });
  assert.deepEqual(await find().then(c => [c.priority, c.due]), [undefined, undefined]);

  await assert.rejects(editCard(id, { priority: "Urgent" }), /High, Medium or Low/);
  await assert.rejects(editCard(id, { due: "tomorrow" }), /YYYY-MM-DD/);
  await assert.rejects(createCard({ title: "Bad", due: "2026-13-01" }), /YYYY-MM-DD/);
});

test("Notion tasks read and write the Priority and Due properties", async t => {
  useBoardConfig(t, "stub-notion-token");
  const writes = [];
  const task = {
    id: "test-task", url: "https://notion.so/test-task", last_edited_time: "2026-12-15T10:00:00.000Z",
    parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
    properties: {
      Name: { title: [{ plain_text: "Ship it" }] }, Status: { status: { name: "This week" } },
      Priority: { select: { name: "high" } }, Due: { date: { start: "2026-12-18T09:00:00.000-08:00" } },
    },
  };
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith("/data_sources/YOUR_TASKS_DATA_SOURCE_ID/query")) return Response.json({ results: [task], has_more: false });
    if (url.endsWith("/query")) return Response.json({ results: [], has_more: false });
    if (url === "https://api.notion.com/v1/pages") { writes.push(JSON.parse(init.body).properties); return Response.json(task); }
    if (url === "https://api.notion.com/v1/pages/test-task") {
      if (init.method === "PATCH") writes.push(JSON.parse(init.body).properties);
      return Response.json(task);
    }
    return new Response("not found", { status: 404 });
  });

  const card = (await getBoard()).cards.find(c => c.id === "test-task");
  assert.deepEqual([card.priority, card.due], ["High", "2026-12-18"]);

  await createCard({ title: "New", column: "week", priority: "Low", due: "2026-12-19" });
  await editCard(task.id, { priority: "Medium", due: "2026-12-20" });
  await editCard(task.id, { priority: null, due: null });
  assert.deepEqual(writes.map(w => [w.Priority, w.Due]), [
    [{ select: { name: "Low" } }, { date: { start: "2026-12-19" } }],
    [{ select: { name: "Medium" } }, { date: { start: "2026-12-20" } }],
    [{ select: null }, { date: null }],
  ]);
});

test("Notion cards can be created and edited without optional properties", async t => {
  useBoardConfig(t, "stub-notion-token");
  const task = {
    id: "test-task", url: "https://notion.so/test-task", last_edited_time: "2026-12-15T10:00:00.000Z",
    parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
    properties: { Name: { title: [{ plain_text: "Old title" }] }, Status: { status: { name: "To-Do's" } } },
  };
  const missing = new Set(["Priority", "Due", "Schedule"]);
  const attempts = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith("/query")) {
      return Response.json({ results: url.includes(task.parent.data_source_id) ? [task] : [], has_more: false });
    }
    if (init.method === "GET") {
      assert.ok(url.endsWith(`/pages/${task.id}`));
      return Response.json(task);
    }
    const { properties } = JSON.parse(init.body);
    attempts.push(properties);
    const rejected = Object.keys(properties).filter(name => missing.has(name));
    if (rejected.length) {
      return Response.json({ message: rejected.map(name => `${name} is not a property that exists.`).join(" ") }, { status: 400 });
    }
    return Response.json(task);
  });
  const fields = { priority: "Low", due: "2026-12-19", start: "2026-12-17", end: "2026-12-18", projectId: "project" };
  await createCard({ title: "New title", area: "Personal", ...fields });
  assert.deepEqual(attempts.splice(0).map(Object.keys), [
    ["Name", "Status", "Project", "Linked project", "Priority", "Due", "Schedule"],
    ["Name", "Status", "Project", "Linked project"],
  ]);

  const card = (await getBoard()).cards.find(c => c.id === task.id);
  assert.deepEqual([card.priority, card.due, card.start, card.end, card.projectId], [undefined, undefined, undefined, undefined, null]);

  missing.delete("Due"); // Available now; don't drop it alongside the properties that are still missing.
  await editCard(task.id, { title: "Edited title", ...fields });
  assert.deepEqual(attempts.splice(0).map(Object.keys), [
    ["Name", "Linked project", "Priority", "Due", "Schedule"],
    ["Name", "Linked project", "Due"],
  ]);

  await editCard(task.id, { priority: null, start: null, end: null });
  assert.deepEqual(attempts.splice(0).map(Object.keys), [["Priority", "Schedule"]]);
});

test("Notion card writes still fail on required properties and other validation errors", async t => {
  useBoardConfig(t, "stub-notion-token");
  let message = "Status is not a property that exists. Priority is not a property that exists.";
  const fetch = t.mock.method(globalThis, "fetch", () => Response.json({ message }, { status: 400 }));
  await assert.rejects(createCard({ title: "New title", priority: "High" }), /Status is not a property that exists/);
  assert.equal(fetch.mock.callCount(), 1);

  message = "Priority is not a property that exists. Due is expected to be rich_text.";
  await assert.rejects(createCard({ title: "New title", priority: "High", due: "2026-12-19" }), /Due is expected to be rich_text/);
  assert.equal(fetch.mock.callCount(), 2);
});

test("Notion cards reject writes when an agent property being written is missing", async t => {
  useBoardConfig(t, "stub-notion-token");
  const task = {
    id: "test-agent",
    parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
    properties: {
      Agent: { select: { name: "Emmy" } },
      Status: { status: { name: "Running" } },
      "Pull Request": { type: "url", url: "https://github.com/Example/Repo/pull/19" },
    },
  };
  const attempts = [];
  let missing;
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (init.method === "GET") return Response.json(task);
    const { properties } = JSON.parse(init.body);
    attempts.push(Object.keys(properties));
    assert.ok(Object.hasOwn(properties, missing));
    return Response.json({ message: `${missing} is not a property that exists.` }, { status: 400 });
  });

  missing = "Agent";
  await assert.rejects(createCard({ title: "New agent card", agent: "Emmy" }), /Agent is not a property that exists/);
  assert.deepEqual(attempts.splice(0), [["Name", "Status", "Agent"]]);

  missing = "Request";
  await assert.rejects(editCard(task.id, { title: "Edited agent card", request: "Instructions" }), /Request is not a property that exists/);
  assert.deepEqual(attempts.splice(0), [["Name", "Request"]]);

  const result = `${EMMY_DISPATCH_CONFIRMATION}\n${newEmmyPrMarker(task.id)}`;
  for (missing of ["Result", "Pull Request"]) {
    await assert.rejects(setAgentState(task.id, "Waiting", result), { message: `Notion 400: ${missing} is not a property that exists.` });
    assert.deepEqual(attempts.splice(0), [["Status", "Result", "Pull Request"]]);
  }
});
