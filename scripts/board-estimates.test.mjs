import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { formatEstimate, isEstimate } from "../src/lib/board-shared.ts";
import { createCard, deleteCard, editCard, getBoard } from "../src/lib/board.ts";

function useBoardEnv(t, notionToken) {
  const token = process.env.NOTION_TOKEN;
  const config = process.env.COMMAND_CENTER_CONFIG;
  const actDir = process.env.COMMAND_CENTER_ACTIVITY_DIR;
  const tempDir = mkdtempSync(join(tmpdir(), "cc-est-"));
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

test("isEstimate validates positive half-step point values up to 100 and formats them", () => {
  for (const valid of [0.5, 1, 2, 3, 5, 8, 13, 100]) assert.ok(isEstimate(valid), `expected ${valid} to be valid`);
  for (const invalid of [0, -1, 100.5, 101, 1.25, Number.NaN, Number.POSITIVE_INFINITY, "3", null, undefined]) {
    assert.ok(!isEstimate(invalid), `expected ${String(invalid)} to be invalid`);
  }
  assert.equal(formatEstimate(1), "1 pt");
  assert.equal(formatEstimate(5), "5 pts");
  assert.equal(formatEstimate(0.5), "0.5 pts");
});

test("sample cards keep, change and clear their point estimates", async t => {
  useBoardEnv(t);
  const id = await createCard({ title: "Estimate me", column: "week", estimate: 5 });
  const find = async () => (await getBoard()).cards.find(c => c.id === id);
  assert.equal((await find()).estimate, 5);

  await editCard(id, { estimate: 3 });
  assert.equal((await find()).estimate, 3);

  await editCard(id, { estimate: null });
  assert.equal((await find()).estimate, undefined);

  await assert.rejects(editCard(id, { estimate: 0 }), /positive number/);
  await assert.rejects(createCard({ title: "Too big", estimate: 120 }), /positive number/);
  await deleteCard(id);
});

test("Notion tasks read and write the Estimate number property when present", async t => {
  useBoardEnv(t, "stub-notion-token");
  const writes = [];
  const task = {
    id: "est-task-1", url: "https://notion.so/est-task-1", last_edited_time: "2026-12-18T10:00:00.000Z",
    parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
    properties: {
      Name: { title: [{ plain_text: "Build charts" }] },
      Status: { status: { name: "This week" } },
      Estimate: { number: 8 },
    },
  };
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith("/data_sources/YOUR_TASKS_DATA_SOURCE_ID/query")) return Response.json({ results: [task], has_more: false });
    if (url.endsWith("/query")) return Response.json({ results: [], has_more: false });
    if (url === "https://api.notion.com/v1/pages") { writes.push(JSON.parse(init.body).properties); return Response.json(task); }
    if (url === "https://api.notion.com/v1/pages/est-task-1") {
      if (init.method === "PATCH") writes.push(JSON.parse(init.body).properties);
      return Response.json(task);
    }
    return new Response("not found", { status: 404 });
  });

  const card = (await getBoard()).cards.find(c => c.id === "est-task-1");
  assert.equal(card.estimate, 8);

  await createCard({ title: "New sized task", column: "backlog", estimate: 3 });
  await editCard(task.id, { estimate: 5 });
  await editCard(task.id, { estimate: null });
  assert.deepEqual(writes.map(w => w.Estimate), [
    { number: 3 },
    { number: 5 },
    { number: null },
  ]);
});

test("Notion tasks fall back to sidecar storage when Estimate property is missing", async t => {
  useBoardEnv(t, "stub-notion-token");
  const task = {
    id: "est-task-fallback", url: "https://notion.so/est-task-fallback", last_edited_time: "2026-12-18T10:00:00.000Z",
    parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
    properties: {
      Name: { title: [{ plain_text: "No Notion column yet" }] },
      Status: { status: { name: "To-Do's" } },
    },
  };
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith("/data_sources/YOUR_TASKS_DATA_SOURCE_ID/query")) return Response.json({ results: [task], has_more: false });
    if (url.endsWith("/query")) return Response.json({ results: [], has_more: false });
    if (init.method === "GET") return Response.json(task);
    const body = JSON.parse(init.body);
    if (body.in_trash) return Response.json(task);
    if ("Estimate" in (body.properties ?? {})) {
      return Response.json({ message: "Estimate is not a property that exists." }, { status: 400 });
    }
    return Response.json(task);
  });

  await createCard({ title: "No Notion column yet", estimate: 5 });
  let card = (await getBoard()).cards.find(c => c.id === task.id);
  assert.equal(card.estimate, 5);

  await editCard(task.id, { estimate: 2 });
  card = (await getBoard()).cards.find(c => c.id === task.id);
  assert.equal(card.estimate, 2);

  await editCard(task.id, { estimate: null });
  card = (await getBoard()).cards.find(c => c.id === task.id);
  assert.equal(card.estimate, undefined);

  await editCard(task.id, { estimate: 3 });
  await deleteCard(task.id);
  card = (await getBoard()).cards.find(c => c.id === task.id);
  assert.equal(card.estimate, undefined);
});
