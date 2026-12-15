import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createCard, createProject, getBoard } from "../src/lib/board.ts";
import { loadConfig } from "../src/lib/config.ts";

function setNotionToken(t: TestContext, token?: string) {
  const prev = process.env.NOTION_TOKEN;
  if (token) process.env.NOTION_TOKEN = token;
  else delete process.env.NOTION_TOKEN;
  t.after(() => {
    if (prev === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = prev;
  });
}

test("a sample project appears on the board and can be picked on a new card", async t => {
  setNotionToken(t);
  const project = await createProject({ name: "  Example project  ", area: "Side Projects" });
  assert.equal(project.name, "Example project");
  assert.equal(project.active, true);
  assert.deepEqual((await getBoard()).projects.find(p => p.id === project.id), project);
  await createCard({ title: "Example task", area: project.area, projectId: project.id });
  assert.equal((await getBoard()).cards.find(c => c.title === "Example task")?.projectId, project.id);
});

test("creating a project writes an active page to the Notion Projects data source", async t => {
  setNotionToken(t, "test-token");
  const board = loadConfig().board!;
  const fetch = t.mock.method(globalThis, "fetch", async (url: string, { method, body }: { method: string; body: string }) => {
    assert.equal(url, "https://api.notion.com/v1/pages");
    assert.equal(method, "POST");
    const page = JSON.parse(body);
    assert.deepEqual(page, {
      parent: { type: "data_source_id", data_source_id: board.notion.projects },
      properties: {
        Name: { title: [{ type: "text", text: { content: "Example project" } }] },
        Area: { select: { name: "Side Projects" } },
        Active: { checkbox: true },
      },
    });
    return Response.json({ id: "project-id", url: "https://www.notion.so/project-id", properties: page.properties });
  });
  const project = await createProject({ name: "  Example project  ", area: "Side Projects" });
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(project.id, "project-id");
  assert.equal(project.name, "Example project");
  assert.equal(project.area, "Side Projects");
  assert.equal(project.active, true);
});

test("creating a project rejects a blank name or an unknown area", async () => {
  await assert.rejects(createProject({ name: "  " }), /needs a name/);
  await assert.rejects(createProject({ name: "Example project", area: "Unsorted" }), /Pick a board area/);
});
