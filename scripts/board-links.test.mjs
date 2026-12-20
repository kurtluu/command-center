import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DELETE, POST } from "../src/app/api/board/links/route.ts";
import { dispatchCard } from "../src/lib/board-dispatch.ts";
import { addCardLink, readAllCardLinks, readCardLinks, removeCardLink, resetSampleCardLinks } from "../src/lib/board-links.ts";
import { activeBlockers, isCardBlocked } from "../src/lib/board-shared.ts";
import { addBoardCardLink, beginAutoRun, createCard, deleteCard, getActiveBlockerIds, getBoard, listWeekAutoCards, moveCard, removeBoardCardLink } from "../src/lib/board.ts";

test("links persist as canonical edges and can be read and removed from either endpoint", t => {
  const path = mkdtempSync(join(tmpdir(), "cc-board-links-"));
  const oldPath = process.env.COMMAND_CENTER_ACTIVITY_DIR;
  process.env.COMMAND_CENTER_ACTIVITY_DIR = path;
  t.after(() => {
    if (oldPath === undefined) delete process.env.COMMAND_CENTER_ACTIVITY_DIR;
    else process.env.COMMAND_CENTER_ACTIVITY_DIR = oldPath;
    rmSync(path, { recursive: true, force: true });
  });
  assert.equal(readAllCardLinks(false).size, 0);
  assert.equal(readCardLinks("card-a", false), undefined);
  assert.deepEqual(addCardLink("card-b", "card-a", "blocked_by", false), { blockedBy: ["card-a"] });
  addCardLink("CARD-A", "CARDB", "blocks", false);
  addCardLink("card-b", "card-a", "duplicate", false);
  addCardLink("Card-A", "CARD-B", "duplicate", false);
  assert.deepEqual(readCardLinks("carda", false), { blocks: ["card-b"], duplicates: ["card-b"] });
  assert.deepEqual(readCardLinks("CARD-B", false), { blockedBy: ["card-a"], duplicates: ["card-a"] });
  assert.deepEqual(JSON.parse(readFileSync(join(path, "card-links.json"), "utf8")), {
    blocks: [["card-a", "card-b"]],
    duplicates: [["card-a", "card-b"]],
  });
  removeCardLink("CARD-B", "CARDA", "duplicate", false);
  removeCardLink("card-a", "card-b", "blocks", false);
  removeCardLink("card-a", "card-b", "blocks", false);
  assert.equal(readAllCardLinks(false).size, 0);
});

test("the links API rejects invalid endpoints and dependency cycles and cleans up deleted cards", async t => {
  const token = process.env.NOTION_TOKEN;
  delete process.env.NOTION_TOKEN;
  t.after(() => { if (token !== undefined) process.env.NOTION_TOKEN = token; });
  resetSampleCardLinks();
  const [a, b, c] = await Promise.all(["Prep", "Draft", "Review"].map(title => createCard({ title, column: "week" })));
  const request = (fromId, toId, kind) => new Request("http://localhost/api/board/links", {
    method: "POST", body: JSON.stringify({ fromId, toId, kind }),
  });
  assert.deepEqual(await (await POST(request(a, b, "blocks"))).json(), { ok: true });
  assert.deepEqual(await (await POST(request(c, b, "blocked_by"))).json(), { ok: true });
  for (const [from, to, kind, message] of [
    [c, a, "blocks", /dependency cycle/],
    [a, a.toUpperCase(), "duplicate", /link to itself/],
    [a, "app:s14", "duplicate", /task or agent cards/],
    [a, "missing", "blocks", /No board card found/],
    [a, b, "related", /Pick a card relationship/],
    [a, "", "blocks", /task or agent cards/],
  ]) {
    const response = await POST(request(from, to, kind));
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, message);
  }
  assert.deepEqual(await (await POST(request(a, c, "duplicate"))).json(), { ok: true });
  assert.deepEqual(await (await DELETE(request(c, a, "duplicate"))).json(), { ok: true });
  assert.deepEqual(await (await POST(request(b, c, "duplicate"))).json(), { ok: true });
  assert.deepEqual((await getBoard()).cards.find(card => card.id === b).links, {
    blocks: [c], blockedBy: [a], duplicates: [c],
  });
  await deleteCard(b);
  assert.equal(readCardLinks(a, true), undefined);
  assert.equal(readCardLinks(b, true), undefined);
  assert.equal(readCardLinks(c, true), undefined);
});

test("stale Notion links can be removed from either endpoint without looking up cards", async t => {
  const path = mkdtempSync(join(tmpdir(), "cc-stale-links-"));
  const saved = { COMMAND_CENTER_ACTIVITY_DIR: process.env.COMMAND_CENTER_ACTIVITY_DIR, NOTION_TOKEN: process.env.NOTION_TOKEN };
  Object.assign(process.env, { COMMAND_CENTER_ACTIVITY_DIR: path, NOTION_TOKEN: "stub-notion" });
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(path, { recursive: true, force: true });
  });
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ in_trash: true }));
  addCardLink("surviving-card", "trashed-card", "duplicate", false);
  addCardLink("trashed-card", "surviving-card", "blocks", false);

  await assert.rejects(removeBoardCardLink("surviving-card", "  ", "duplicate"), /Pick two task or agent cards/);
  await assert.rejects(removeBoardCardLink("app:external", "surviving-card", "blocks"), /Pick two task or agent cards/);
  await assert.rejects(removeBoardCardLink("surviving-card", "trashed-card", "related"), /Pick a card relationship/);
  await removeBoardCardLink(" SURVIVINGCARD ", "trashed-card", "duplicate");
  const response = await DELETE(new Request("http://localhost/api/board/links", {
    method: "DELETE",
    body: JSON.stringify({ fromId: "trashed-card", toId: "surviving-card", kind: "blocks" }),
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(readAllCardLinks(false).size, 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test("moving the last blocker to Done unblocks dispatch; merely assigning an agent is allowed", async t => {
  const token = process.env.NOTION_TOKEN;
  delete process.env.NOTION_TOKEN;
  t.after(() => { if (token !== undefined) process.env.NOTION_TOKEN = token; });
  const blocker = await createCard({ title: "Gather sources", column: "doing" });
  const id = await createCard({ title: "Summarize sources", column: "week" });
  await addBoardCardLink(id, blocker, "blocked_by");
  const getCards = async () => new Map((await getBoard()).cards.map(card => [card.id, card]));
  const cards = await getCards();
  assert.deepEqual(activeBlockers({ ...cards.get(id), links: { blockedBy: [blocker.toUpperCase(), "missing"] } }, cards), [cards.get(blocker)]);
  assert.equal(isCardBlocked(cards.get(id), cards), true);
  assert.equal(isCardBlocked(cards.get(blocker), cards), false);
  await assert.rejects(dispatchCard({ id, agent: "Linus", run: true }), /Card is blocked by incomplete dependencies/);
  assert.equal((await getCards()).get(id).agent, undefined);
  assert.equal((await dispatchCard({ id, agent: "Linus" })).started, false);

  await moveCard(blocker, "done");
  const after = await getCards();
  assert.equal(isCardBlocked(after.get(id), after), false);
  assert.deepEqual(await getActiveBlockerIds(id), []);
  assert.equal((await dispatchCard({ id, agent: "Linus", run: true })).started, true);
});

test("Notion Auto candidates are hidden and cannot be claimed while dependencies are incomplete", async t => {
  const activity = mkdtempSync(join(tmpdir(), "cc-auto-links-"));
  const env = {
    COMMAND_CENTER_ACTIVITY_DIR: activity,
    COMMAND_CENTER_CONFIG: "config/command-center.example.json",
    NOTION_TOKEN: "stub-notion",
  };
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(activity, { recursive: true, force: true });
  });
  const makePage = (id, status, extras = {}) => ({
    id,
    parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
    last_edited_time: new Date().toISOString(),
    properties: { Status: { status: { name: status } }, Agent: { select: { name: "Auto" } } },
    ...extras,
  });
  const ready = makePage("ready", "This week");
  const queued = makePage("queued", "This week");
  const blocker = makePage("blocker", "In progress");
  const archived = makePage("archived", "In progress", { archived: true });
  const trashed = makePage("trashed", "In progress", { in_trash: true });
  const moved = makePage("moved", "In progress");
  const pages = new Map([ready, queued, blocker, archived, trashed, moved].map(page => [page.id, page]));
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, { method }) => {
    calls.push([url, method]);
    if (url.endsWith("/query")) return Response.json({ results: [ready, queued], has_more: false });
    const id = url.split("/").at(-1);
    const page = pages.get(id);
    return page ? Response.json(page) : Response.json({ message: "Not found" }, { status: 404 });
  });
  assert.deepEqual(await getActiveBlockerIds(ready.id), []);
  assert.deepEqual(calls, []);
  await addBoardCardLink(blocker.id, queued.id, "blocks");
  await addBoardCardLink(moved.id, queued.id, "blocks");
  moved.parent.data_source_id = "OTHER_DATA_SOURCE_ID";
  for (const id of [archived.id, trashed.id, "missing"]) addCardLink(id, queued.id, "blocks", false);
  assert.deepEqual(await getActiveBlockerIds(queued.id), [blocker.id]);
  assert.deepEqual((await listWeekAutoCards()).map(card => card.id), [ready.id]);
  assert.equal(await beginAutoRun(queued.id), undefined);
  assert.equal(calls.some(([, method]) => method === "PATCH"), false);

  blocker.properties.Status.status.name = "Done";
  const selectable = (await listWeekAutoCards()).find(card => card.id === queued.id);
  assert.ok(selectable);
  blocker.properties.Status.status.name = "In progress";
  const selection = { agent: "Linus", version: selectable.version };
  assert.equal(await beginAutoRun(queued.id, selection), undefined);
  blocker.properties.Status.status.name = "Done";
  assert.equal((await beginAutoRun(queued.id, selection)).id, queued.id);
  assert.equal(calls.filter(([, method]) => method === "PATCH").length, 1);
});
