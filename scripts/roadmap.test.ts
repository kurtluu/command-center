import assert from "node:assert/strict";
import { test } from "node:test";
import { getRoadmap } from "../src/lib/board.ts";
import type { Project } from "../src/lib/board-shared.ts";
import { loadConfig } from "../src/lib/config.ts";
import { buildRoadmap, DAY_MS, type RoadmapCard } from "../src/lib/roadmap.ts";

const project = (id: string, active = true): Project =>
  ({ id, active, name: id, color: "#000", area: null, link: null, url: "#" });
const card = (id: string, fields: Partial<RoadmapCard> = {}): RoadmapCard =>
  ({ id, title: id, projectId: "one", column: "week", ...fields });
const day = (s: string) => Date.parse(s) / DAY_MS;

test("roadmap dates span schedules and deadlines; deadlines on the same day share a marker", () => {
  const { rows: [row], range } = buildRoadmap([project("one")], [
    card("release", { start: "2026-03-07T23:30", end: "2026-03-11T02:00", due: "2026-03-10" }),
    card("review", { column: "done", due: "2026-03-09" }),
    card("ship", { due: "2026-03-10" }),
    card("untimed", { column: "done" }),
    card("other", { projectId: "another", due: "2027-01-01" }),
    card("unlinked", { projectId: null, due: "2027-01-01" }),
  ]);
  assert.deepEqual(range, { start: day("2026-03-07"), end: day("2026-03-11") });
  assert.equal(row.start, range!.start);
  assert.equal(row.end, range!.end);
  assert.equal(row.done, 2);
  assert.equal(row.total, 4);
  assert.deepEqual(row.milestones, [
    { day: day("2026-03-09"), cards: [{ id: "review", title: "review", done: true }] },
    { day: day("2026-03-10"), cards: [
      { id: "release", title: "release", done: false }, { id: "ship", title: "ship", done: false },
    ] },
  ]);
});

test("undated, inactive, and empty projects remain visible without inventing dates", () => {
  const { rows, range } = buildRoadmap([project("archived", false), project("one")], [
    card("unscheduled", { due: "2026-02-30" }),
  ]);
  assert.equal(range, null);
  assert.deepEqual(rows.map(({ project, start, end, total, done, milestones }) => ({
    id: project.id, start, end, total, done, milestones,
  })), [
    { id: "one", start: null, end: null, total: 1, done: 0, milestones: [] },
    { id: "archived", start: null, end: null, total: 0, done: 0, milestones: [] },
  ]);
  assert.deepEqual(buildRoadmap([], []), { rows: [], range: null });
});

test("the live roadmap is read-only and includes older Done cards on subsequent Notion pages", async t => {
  const token = process.env.NOTION_TOKEN;
  process.env.NOTION_TOKEN = "test-token";
  t.after(() => {
    if (token === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = token;
  });
  const { projects, tasks } = loadConfig().board!.notion;
  const task = (id: string, status: string) => ({
    id,
    last_edited_time: "2020-01-01T00:00:00Z",
    properties: {
      Name: { title: [{ plain_text: id }] },
      Status: { status: { name: status } },
      "Linked project": { relation: [{ id: "p" }] },
      Due: { date: { start: "2026-03-10" } },
    },
  });
  const fetch = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.method, "POST");
    if (url.endsWith(`/data_sources/${projects}/query`)) {
      return Response.json({ results: [{ id: "p", properties: {} }] });
    }
    assert.ok(url.endsWith(`/data_sources/${tasks}/query`));
    const body = JSON.parse(init.body as string);
    assert.deepEqual(body.filter, { property: "Linked project", relation: { is_not_empty: true } });
    const offset = Number(body.start_cursor ?? 0);
    if (offset === 1000) return Response.json({ results: [task("old", "Done")] });
    return Response.json({
      results: Array.from({ length: 100 }, (_, i) => task(`open-${offset + i}`, "Running")),
      has_more: true, next_cursor: String(offset + 100),
    });
  });
  const { rows: [row], range, source } = await getRoadmap();
  assert.equal(source, "notion");
  assert.equal(fetch.mock.callCount(), 12);
  assert.equal(row.total, 1001);
  assert.equal(row.done, 1);
  assert.deepEqual(range, { start: day("2026-03-10"), end: day("2026-03-10") });
});
