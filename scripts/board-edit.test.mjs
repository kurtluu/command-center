import assert from "node:assert/strict";
import { test } from "node:test";
import { startRun } from "../src/lib/agents.ts";
import { AGENTS, resolveRoutableAgent } from "../src/lib/board-shared.ts";
import { createCard, editCard, getBoard, getAgentCard } from "../src/lib/board.ts";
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

test("editing a sample task assigns, changes and removes its agent without moving it", async t => {
  useBoardConfig(t);

  await createCard({ title: "Edit me", column: "week" });
  const { id } = (await getBoard()).cards.find(c => c.title === "Edit me");
  await editCard(id, { title: " Edited title\nDetail ", agent: "Antigravity", request: "Draft an outline" });
  const assigned = await getAgentCard(id);
  assert.equal(assigned.title, "Edited title");
  assert.equal(assigned.fullTitle, "Edited title\nDetail");
  assert.equal(assigned.request, "Draft an outline");
  assert.equal(assigned.agent, "Antigravity");
  assert.equal(assigned.column, "week");

  await editCard(id, { agent: "Emmy" });
  assert.equal((await getAgentCard(id)).agent, "Linus");
  assert.equal((await getAgentCard(id)).request, "Draft an outline");
  running.set(id, Date.now());
  try {
    await assert.rejects(editCard(id, { agent: null }), /run to finish/);
  } finally {
    running.delete(id);
  }
  await editCard(id, { agent: null });
  const unassigned = (await getBoard()).cards.find(c => c.id === id);
  assert.equal(unassigned.source, "task");
  assert.equal(unassigned.agent, undefined);
  assert.equal(unassigned.request, "Draft an outline");
  assert.equal(unassigned.column, "week");
  assert.equal(unassigned.fullTitle, "Edited title\nDetail");
  await editCard(id, { request: "" });
  assert.equal((await getBoard()).cards.find(c => c.id === id).request, undefined);
  await assert.rejects(editCard("app:s14", { title: "New" }), /task or agent card/);
  await assert.rejects(editCard(id, { title: " " }), /needs a title/);
});

test("Aifred Jr can be assigned manually, but is not routable or runnable without a webhook", async t => {
  useBoardConfig(t);
  const url = process.env.ORCA_AIFRED_JR_WEBHOOK_URL;
  delete process.env.ORCA_AIFRED_JR_WEBHOOK_URL;
  t.after(() => { if (url !== undefined) process.env.ORCA_AIFRED_JR_WEBHOOK_URL = url; });
  const id = await createCard({ title: "Run in Orca", column: "week" });
  await editCard(id, { agent: "Aifred Jr (Orca)" });
  assert.equal((await getAgentCard(id)).agent, "Aifred Jr (Orca)");
  assert.equal(resolveRoutableAgent("Aifred Jr (Orca)"), null);
  assert.equal((await getBoard()).aifredJrRunEnabled, false);
  await assert.rejects(startRun(id), /Set ORCA_AIFRED_JR_WEBHOOK_URL on the server/);
  assert.equal((await getAgentCard(id)).column, "week");
});

test("editing a Notion task only patches changed properties in the board data source", async t => {
  useBoardConfig(t, "stub-notion-token");
  const writes = [];
  const page = {
    id: "test-task",
    parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
    properties: {
      Name: { title: [{ type: "text", plain_text: "Review", href: "https://example.com" }] },
      Request: { rich_text: [{ type: "mention", plain_text: "Spec" }] },
    },
  };
  t.mock.method(globalThis, "fetch", (url, init) => {
    assert.equal(url, "https://api.notion.com/v1/pages/test-task");
    if (init.method === "PATCH") writes.push(JSON.parse(init.body).properties);
    return Response.json(page);
  });

  await editCard(page.id, { title: " Review ", agent: "Emmy", request: " Spec " });
  await editCard(page.id, { title: "Review", request: "Spec" });
  await editCard(page.id, { title: "Updated title", request: "Updated request" });
  await editCard(page.id, { area: null, projectId: null, agent: null, request: "" });
  page.parent.data_source_id = "other-source";
  await assert.rejects(editCard(page.id, { title: "Not a board task" }), /Not a board task/);
  assert.deepEqual(writes, [
    { Agent: { select: { name: "Linus" } } },
    { Name: { title: [{ type: "text", text: { content: "Updated title" } }] }, Request: { rich_text: [{ type: "text", text: { content: "Updated request" } }] } },
    { Project: { select: null }, "Linked project": { relation: [] }, Agent: { select: null }, Request: { rich_text: [] } },
  ]);
});

test("the board offers Linus and new Notion cards use that name", async t => {
  useBoardConfig(t, "stub-notion-token");
  const writes = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    assert.equal(url, "https://api.notion.com/v1/pages");
    assert.equal(init.method, "POST");
    writes.push(JSON.parse(init.body).properties.Agent);
    return Response.json({ id: "new-linus-card" });
  });
  assert.ok(AGENTS.includes("Linus"));
  assert.ok(!AGENTS.includes("Emmy"));
  assert.equal(await createCard({ title: "New Linus card", agent: "Linus" }), "new-linus-card");
  assert.deepEqual(writes, [{ select: { name: "Linus" } }]);
});

test("legacy Hermes cards read as Aifred and new assignments write Aifred", async t => {
  useBoardConfig(t, "stub-notion-token");
  const page = {
    id: "legacy-hermes-card",
    parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
    properties: { Agent: { select: { name: "Hermes" } } },
  };
  const writes = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (init.method === "PATCH" || url.endsWith("/v1/pages")) {
      writes.push(JSON.parse(init.body).properties.Agent);
    }
    if (url.endsWith("/query")) {
      return Response.json({ results: url.includes("YOUR_TASKS_DATA_SOURCE_ID") ? [page] : [] });
    }
    return Response.json(page);
  });
  assert.equal((await getAgentCard(page.id)).agent, "Aifred");
  assert.ok(AGENTS.includes("Aifred"));
  assert.ok(!AGENTS.includes("Hermes"));
  await createCard({ title: "New Aifred card", agent: "Aifred" });
  await editCard(page.id, { agent: "Hermes" });
  assert.deepEqual(writes, [{ select: { name: "Aifred" } }, { select: { name: "Aifred" } }]);
});
