import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCard, deleteCard, getAgentCard, getBoard, splitCard } from "../src/lib/board.ts";

function useBoardConfig(t, notionToken) {
  const token = process.env.NOTION_TOKEN;
  const config = process.env.COMMAND_CENTER_CONFIG;
  const activityDir = process.env.COMMAND_CENTER_ACTIVITY_DIR;
  const dir = mkdtempSync(join(tmpdir(), "cc-split-"));
  t.after(() => {
    if (token === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = token;
    if (config === undefined) delete process.env.COMMAND_CENTER_CONFIG;
    else process.env.COMMAND_CENTER_CONFIG = config;
    if (activityDir === undefined) delete process.env.COMMAND_CENTER_ACTIVITY_DIR;
    else process.env.COMMAND_CENTER_ACTIVITY_DIR = activityDir;
    rmSync(dir, { recursive: true, force: true });
  });
  if (notionToken === undefined) delete process.env.NOTION_TOKEN;
  else process.env.NOTION_TOKEN = notionToken;
  process.env.COMMAND_CENTER_CONFIG = "config/command-center.example.json";
  process.env.COMMAND_CENTER_ACTIVITY_DIR = dir;
}

test("splitting a sample card creates linked sub cards, each with its own agent and inherited metadata", async t => {
  useBoardConfig(t);

  const parentId = await createCard({
    title: "Launch portfolio refresh",
    area: "Portfolio",
    projectId: "p-pf",
    priority: "High",
    due: "2026-12-28",
    column: "week",
  });

  const ids = await splitCard(parentId, [
    { title: "Audit copy and structure", agent: "Claude Code", request: "Review the homepage copy." },
    { title: "Build responsive gallery", agent: "Linus", request: "Implement the responsive project grid." },
    { title: "Pick final hero photo", agent: null },
  ]);

  assert.equal(ids.length, 3);
  const board = await getBoard();
  const subs = ids.map(id => board.cards.find(c => c.id === id));

  assert.equal(subs[0]?.parentId, parentId);
  assert.equal(subs[0]?.agent, "Claude Code");
  assert.equal(subs[0]?.source, "agent");
  assert.equal(subs[0]?.request, "Review the homepage copy.");
  assert.equal(subs[0]?.area, "Portfolio");
  assert.equal(subs[0]?.projectId, "p-pf");
  assert.equal(subs[0]?.priority, "High");
  assert.equal(subs[0]?.due, "2026-12-28");
  assert.equal(subs[0]?.column, "week");

  assert.equal(subs[1]?.parentId, parentId);
  assert.equal(subs[1]?.agent, "Linus");
  assert.equal(subs[1]?.source, "agent");
  assert.equal(subs[1]?.request, "Implement the responsive project grid.");

  assert.equal(subs[2]?.parentId, parentId);
  assert.equal(subs[2]?.agent, undefined);
  assert.equal(subs[2]?.source, "task");

  assert.equal((await getAgentCard(ids[0])).agent, "Claude Code");
  assert.equal((await getAgentCard(ids[1])).agent, "Linus");

  // Sub cards cannot be split further.
  await assert.rejects(splitCard(ids[0], [{ title: "Nested" }]), /can't be split further/);
  await assert.rejects(splitCard("app:s14", [{ title: "Nope" }]), /task or agent card/);
  await assert.rejects(splitCard(parentId, []), /at least one sub card/);
  await assert.rejects(splitCard(parentId, [{ title: "   " }]), /needs a title/);
  await assert.rejects(splitCard(parentId, [{ title: "Bad agent", agent: "UnknownBot" }]), /supported agent/);

  // Deleting the parent keeps the sub cards as standalone cards.
  await deleteCard(parentId);
  const afterDelete = await getBoard();
  assert.equal(afterDelete.cards.find(c => c.id === parentId), undefined);
  for (const id of ids) {
    const remaining = afterDelete.cards.find(c => c.id === id);
    assert.ok(remaining);
    assert.equal(remaining.parentId, undefined);
  }
});

test("splitting a Notion card writes Parent relation when present and falls back to sidecar when absent", async t => {
  useBoardConfig(t, "stub-notion-token");

  const parentPage = {
    id: "parent-task-id",
    url: "https://www.notion.so/parent-task-id",
    last_edited_time: "2026-12-16T00:00:00.000Z",
    created_time: "2026-12-16T00:00:00.000Z",
    parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
    properties: {
      Name: { title: [{ plain_text: "Big Notion feature" }] },
      Status: { status: { name: "This week" } },
      Project: { select: { name: "Side Projects" } },
      "Linked project": { relation: [{ id: "proj-1" }] },
      Priority: { select: { name: "High" } },
      Due: { date: { start: "2026-12-30" } },
    },
  };

  let createdCount = 0;
  const createdPages = [];
  const postPayloads = [];

  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url === "https://api.notion.com/v1/pages/parent-task-id" && init.method === "GET") {
      return Response.json(parentPage);
    }
    if (url === "https://api.notion.com/v1/pages" && init.method === "POST") {
      const body = JSON.parse(init.body);
      postPayloads.push(body.properties);
      // Simulate Notion database without a Parent relation property.
      if ("Parent" in body.properties) {
        return new Response(JSON.stringify({ message: "Parent is not a property that exists." }), { status: 400 });
      }
      const id = `sub-task-${++createdCount}`;
      const page = {
        id,
        url: `https://www.notion.so/${id}`,
        last_edited_time: "2026-12-16T00:01:00.000Z",
        created_time: "2026-12-16T00:01:00.000Z",
        parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
        properties: body.properties,
      };
      createdPages.push(page);
      return Response.json(page);
    }
    if (url.endsWith("/query")) {
      const results = url.includes("YOUR_TASKS_DATA_SOURCE_ID") ? [parentPage, ...createdPages] : [];
      return Response.json({ results, has_more: false, next_cursor: null });
    }
    throw new Error(`Unexpected fetch: ${init.method} ${url}`);
  });

  const ids = await splitCard(parentPage.id, [
    { title: "Backend API", agent: "Claude Code", request: "Add endpoint" },
    { title: "Frontend UI", agent: "Aifred", request: "Wire form" },
  ]);

  assert.deepEqual(ids, ["sub-task-1", "sub-task-2"]);
  // First attempt included Parent relation, retry omitted it cleanly.
  assert.deepEqual(postPayloads[0].Parent, { relation: [{ id: "parent-task-id" }] });
  assert.equal("Parent" in postPayloads[1], false);
  assert.deepEqual(postPayloads[1].Agent, { select: { name: "Claude Code" } });
  assert.deepEqual(postPayloads[3].Agent, { select: { name: "Aifred" } });

  const board = await getBoard({ includePullRequests: false });
  const sub1 = board.cards.find(c => c.id === "sub-task-1");
  const sub2 = board.cards.find(c => c.id === "sub-task-2");
  assert.equal(sub1?.parentId, "parent-task-id");
  assert.equal(sub1?.agent, "Claude Code");
  assert.equal(sub2?.parentId, "parent-task-id");
  assert.equal(sub2?.agent, "Aifred");
});

test("splitCard rolls back earlier sub cards when creating a later row fails", async t => {
  useBoardConfig(t);
  const previousToken = process.env.NOTION_TOKEN;
  process.env.NOTION_TOKEN = "secret-test-token";
  t.after(() => {
    if (previousToken === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = previousToken;
  });

  const parentPage = {
    id: "parent-rollback-id",
    url: "https://www.notion.so/parent-rollback-id",
    last_edited_time: "2026-12-16T00:00:00.000Z",
    created_time: "2026-12-16T00:00:00.000Z",
    parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
    properties: {
      Name: { title: [{ plain_text: "Rollback parent" }] },
      Status: { status: { name: "This week" } },
    },
  };

  let createdCount = 0;
  const createdById = new Map();
  const trashedIds = [];

  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url === "https://api.notion.com/v1/pages/parent-rollback-id" && init.method === "GET") {
      return Response.json(parentPage);
    }
    if (url === "https://api.notion.com/v1/pages" && init.method === "POST") {
      const body = JSON.parse(init.body);
      if (createdCount >= 1) {
        return new Response(JSON.stringify({ message: "Notion unavailable" }), { status: 503 });
      }
      const id = `sub-rollback-${++createdCount}`;
      const page = {
        id,
        url: `https://www.notion.so/${id}`,
        last_edited_time: "2026-12-16T00:01:00.000Z",
        created_time: "2026-12-16T00:01:00.000Z",
        parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
        properties: body.properties,
      };
      createdById.set(id, page);
      return Response.json(page);
    }
    const getMatch = url.match(/^https:\/\/api\.notion\.com\/v1\/pages\/(sub-rollback-\d+)$/);
    if (getMatch && init.method === "GET") {
      return Response.json(createdById.get(getMatch[1]));
    }
    if (getMatch && init.method === "PATCH") {
      const body = JSON.parse(init.body);
      if (body.in_trash) trashedIds.push(getMatch[1]);
      return Response.json({ ...createdById.get(getMatch[1]), in_trash: true });
    }
    throw new Error(`Unexpected fetch: ${init.method} ${url}`);
  });

  await assert.rejects(
    () => splitCard(parentPage.id, [
      { title: "First sub card", agent: "Claude Code" },
      { title: "Second sub card", agent: "Linus" },
    ]),
    /Notion unavailable/,
  );

  assert.deepEqual(trashedIds, ["sub-rollback-1"]);
});

test("deleting a Notion parent clears local parent-id sidecars so surviving sub cards can be split", async t => {
  useBoardConfig(t);
  const previousToken = process.env.NOTION_TOKEN;
  process.env.NOTION_TOKEN = "secret-test-token";
  t.after(() => {
    if (previousToken === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = previousToken;
  });

  const pages = new Map([
    ["parent-del-id", {
      id: "parent-del-id",
      url: "https://www.notion.so/parent-del-id",
      last_edited_time: "2026-12-16T00:00:00.000Z",
      created_time: "2026-12-16T00:00:00.000Z",
      parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
      properties: {
        Name: { title: [{ plain_text: "Parent to delete" }] },
        Status: { status: { name: "This week" } },
      },
    }],
  ]);

  let createdCount = 0;
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url === "https://api.notion.com/v1/pages" && init.method === "POST") {
      const body = JSON.parse(init.body);
      if ("Parent" in body.properties) {
        return new Response(JSON.stringify({ message: "Parent is not a property that exists." }), { status: 400 });
      }
      const id = `sub-del-${++createdCount}`;
      const page = {
        id,
        url: `https://www.notion.so/${id}`,
        last_edited_time: "2026-12-16T00:01:00.000Z",
        created_time: "2026-12-16T00:01:00.000Z",
        parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
        properties: body.properties,
      };
      pages.set(id, page);
      return Response.json(page);
    }
    const pageMatch = url.match(/^https:\/\/api\.notion\.com\/v1\/pages\/([^/]+)$/);
    if (pageMatch && init.method === "GET") {
      return Response.json(pages.get(pageMatch[1]));
    }
    if (pageMatch && init.method === "PATCH") {
      const body = JSON.parse(init.body);
      if (body.in_trash) pages.delete(pageMatch[1]);
      return Response.json({ id: pageMatch[1], in_trash: true });
    }
    if (url.endsWith("/query")) {
      const results = url.includes("YOUR_TASKS_DATA_SOURCE_ID") ? [...pages.values()] : [];
      return Response.json({ results, has_more: false, next_cursor: null });
    }
    throw new Error(`Unexpected fetch: ${init.method} ${url}`);
  });

  const [childId] = await splitCard("parent-del-id", [{ title: "Surviving child", agent: "Claude Code" }]);
  assert.equal(childId, "sub-del-1");

  // Delete parent; surviving child should lose its local parentId and become splittable again.
  await deleteCard("parent-del-id");

  const boardAfterDelete = await getBoard({ includePullRequests: false });
  const surviving = boardAfterDelete.cards.find(c => c.id === childId);
  assert.equal(surviving?.parentId, undefined);

  const [grandchildId] = await splitCard(childId, [{ title: "Follow-up task", agent: "Linus" }]);
  assert.equal(grandchildId, "sub-del-2");
});
