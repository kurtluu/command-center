import assert from "node:assert/strict";
import { test } from "node:test";
import { createCard, deleteCard, getBoard } from "../src/lib/board.ts";
import { running } from "../src/lib/run-state.ts";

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

test("delete removes only the selected sample card and protects applications and active runs", async t => {
  useBoardConfig(t);
  await createCard({ title: "Delete me", agent: "Hermes" });
  const { cards } = await getBoard();
  const { id } = cards.find(c => c.title === "Delete me");
  const app = cards.find(c => c.source === "app");

  await assert.rejects(deleteCard(app.id), /task or agent card/);
  running.set(id, Date.now());
  try {
    await assert.rejects(deleteCard(id), /run to finish/);
  } finally {
    running.delete(id);
  }
  await deleteCard(id);
  assert.deepEqual((await getBoard()).cards, cards.filter(c => c.id !== id));
  await assert.rejects(deleteCard(id), /Not a board task/);
});

test("delete moves board tasks to the Notion trash, but leaves other pages alone", async t => {
  useBoardConfig(t, "stub-notion-token");
  const page = { id: "test-task", parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" } };
  const writes = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    assert.equal(url, "https://api.notion.com/v1/pages/test-task");
    if (init.method === "PATCH") writes.push(JSON.parse(init.body));
    else assert.equal(init.method, "GET");
    return Response.json(page);
  });

  await deleteCard(page.id);
  page.parent.data_source_id = "other-source";
  await assert.rejects(deleteCard(page.id), /Not a board task/);
  assert.deepEqual(writes, [{ in_trash: true }]);
});
