import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createCard, createProject, deleteProject, getBoard, updateProjectColor } from "../src/lib/board.ts";
import { boardAgentOptions, NOTION_HEX } from "../src/lib/board-shared.ts";
import { loadConfig } from "../src/lib/config.ts";

test("agent picker labels show configured models without changing agent values", () => {
  assert.deepEqual(boardAgentOptions({ "Claude Code": " Example CLI model ", Aifred: "Example API model", Linus: " " }), [
    { value: "Auto", label: "Auto" },
    { value: "Claude Code", label: "Claude Code · Example CLI model" },
    { value: "Antigravity", label: "Antigravity · Model not set" },
    { value: "Aifred", label: "Aifred · Example API model" },
    { value: "Linus", label: "Linus · Model not set" },
    { value: "Aifred Jr (Orca)", label: "Aifred Jr (Orca)" },
  ]);
});

test("agent picker defaults to Linus Fusion unless Linus has a configured model", () => {
  assert.deepEqual(boardAgentOptions().find(option => option.value === "Linus"), {
    value: "Linus", label: "Linus · Linus Fusion",
  });
  const options = boardAgentOptions({ Aifred: "Example API model" });
  assert.equal(options.find(option => option.value === "Linus")?.label, "Linus · Linus Fusion");
  assert.equal(boardAgentOptions({ Linus: "Custom model" }).find(option => option.value === "Linus")?.label, "Linus · Custom model");
});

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

test("changing a sample project's color changes only its color", async t => {
  setNotionToken(t);
  const project = await createProject({ name: "Sample project to recolor", area: "Side Projects" });
  const expected = { ...project, color: NOTION_HEX.green };
  assert.deepEqual(await updateProjectColor(project.id, "green"), expected);
  assert.deepEqual((await getBoard()).projects.find(p => p.id === project.id), expected);
  await assert.rejects(updateProjectColor("unknown-id", "green"), /Not a board project/);
});

test("changing a Notion project's color writes only Color and reuses the existing option", async t => {
  setNotionToken(t, "test-token");
  const { projects } = loadConfig().board!.notion;
  const page = {
    id: "project-id",
    parent: { data_source_id: projects.replaceAll("-", "") },
    properties: {
      Name: { title: [{ plain_text: "Example project" }] },
      Color: { select: { name: "Green" } },
    },
  };
  const fetch = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith(`/data_sources/${projects}`)) return Response.json({
      properties: { Color: { select: { options: [{ id: "pink-option", name: "Pink" }] } } },
    });
    assert.equal(url, "https://api.notion.com/v1/pages/project-id");
    if (init.method === "PATCH") {
      assert.deepEqual(JSON.parse(init.body as string), { properties: { Color: { select: { id: "pink-option" } } } });
      page.properties.Color.select.name = "Pink";
    }
    return Response.json(page);
  });

  await assert.rejects(updateProjectColor(" ", "pink"), /No project id/);
  await assert.rejects(updateProjectColor(page.id, "constructor"), /Pick a project color/);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal((await updateProjectColor(page.id, "pink")).color, NOTION_HEX.pink);
  assert.deepEqual(fetch.mock.calls.map(c => c.arguments[1]?.method), ["GET", "GET", "PATCH"]);

  page.parent.data_source_id = "other-source";
  await assert.rejects(updateProjectColor(page.id, "blue"), /Not a board project/);
  assert.deepEqual(fetch.mock.calls.map(c => c.arguments[1]?.method), ["GET", "GET", "PATCH", "GET"]);
});

test("deleting a sample project keeps its cards and their areas", async t => {
  setNotionToken(t);
  const project = await createProject({ name: "Sample project to delete", area: "Side Projects" });
  await createCard({ title: "Inherited area", projectId: project.id });
  await createCard({ title: "Explicit area", area: "Personal", projectId: project.id });
  const before = await getBoard();
  const linked = before.cards.filter(c => c.projectId === project.id);
  assert.deepEqual(linked.map(c => c.area), ["Side Projects", "Personal"]);

  await deleteProject(project.id);
  const after = await getBoard();
  assert.deepEqual(after.projects, before.projects.filter(p => p.id !== project.id));
  assert.deepEqual(after.cards, before.cards.map(c => c.projectId === project.id ? { ...c, projectId: null } : c));
  await assert.rejects(deleteProject(project.id), /Not a board project/);
});

test("deleting a Notion project unlinks its tasks before trashing it", async t => {
  setNotionToken(t, "test-token");
  const { projects, tasks } = loadConfig().board!.notion;
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.endsWith("/pages/project-id")) return Response.json({
      id: "project-id",
      parent: { data_source_id: projects.replaceAll("-", "") },
      properties: { Area: { select: { name: "Side Projects" } } },
    });
    if (url.endsWith("/query")) return Response.json({
      results: [
        { id: "inherited-area", properties: { Project: { select: null } } },
        { id: "explicit-area", properties: { Project: { select: { name: "Personal" } } } },
      ],
    });
    return Response.json({});
  });

  await deleteProject("project-id");
  assert.deepEqual(fetch.mock.calls.map(({ arguments: [url, init] }) => [
    new URL(url as string).pathname, init?.method, init?.body ? JSON.parse(init.body as string) : undefined,
  ]), [
    ["/v1/pages/project-id", "GET", undefined],
    [`/v1/data_sources/${tasks}/query`, "POST", { page_size: 100, filter: { property: "Linked project", relation: { contains: "project-id" } } }],
    ["/v1/pages/inherited-area", "PATCH", { properties: { "Linked project": { relation: [] }, Project: { select: { name: "Side Projects" } } } }],
    ["/v1/pages/explicit-area", "PATCH", { properties: { "Linked project": { relation: [] } } }],
    ["/v1/pages/project-id", "PATCH", { in_trash: true }],
  ]);
});

test("deleting a Notion project with no tasks only trashes the project", async t => {
  setNotionToken(t, "test-token");
  const { projects } = loadConfig().board!.notion;
  const fetch = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (init.method === "GET") return Response.json({ id: "project-id", parent: { data_source_id: projects }, properties: {} });
    if (init.method === "POST") return Response.json({ results: [] });
    assert.equal(url, "https://api.notion.com/v1/pages/project-id");
    assert.equal(init.body, JSON.stringify({ in_trash: true }));
    return Response.json({});
  });
  await deleteProject("project-id");
  assert.deepEqual(fetch.mock.calls.map(c => c.arguments[1]?.method), ["GET", "POST", "PATCH"]);
});

test("deleting rejects a blank id and refuses to trash a page outside board projects", async t => {
  setNotionToken(t, "test-token");
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({
    id: "task-id", parent: { data_source_id: loadConfig().board!.notion.tasks }, properties: {},
  }));
  await assert.rejects(deleteProject("  "), /No project id/);
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(deleteProject("task-id"), /Not a board project/);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(fetch.mock.calls[0].arguments[1]?.method, "GET");
});
