import assert from "node:assert/strict";
import test from "node:test";
import type { Row } from "../src/lib/dashboard.ts";
import type { DayRow } from "../src/lib/day.ts";
import { buildTimeRing, donutPaths } from "../src/lib/time-ring.ts";

function weekRow(id: string, color: string, actual: number, hist: number[], children?: Row[]): Row {
  return { id, name: id, color, actual, hist, children, target: null, kind: "none", planned: 0, status: null };
}

function dayRow(id: string, actual: number): DayRow {
  return { id, name: id, color: "blue", actual, weekTarget: null, kind: "none", planned: 0, status: null, need: null, usual: null };
}

test("week slices split mixed-color groups, keep same-color groups, and sort by logged hours", () => {
  const chart = buildTimeRing([
    weekRow("Break", "yellow", 3, [3], [
      weekRow("Rest", "yellow", 2, [0, 2, 1, 2]),
      weekRow("Scrolling", "red", 1, [1, 0, 0, 1]),
      weekRow("Idle", "yellow", 0, [2, 0]),
    ]),
    weekRow("Job", "blue", 5, [3, 0, 5], [
      weekRow("Coding", "blue", 5, [3, 0, 5]),
    ]),
    weekRow("Unsorted", "gray", 2, [2]),
    weekRow("unaccounted", "gray", 158, [158]),
  ]);
  assert.equal(chart.total, 10);
  assert.deepEqual(chart.slices.map(({ id, color, pct, lastWeek, avg }) => [id, color, pct, lastWeek, avg]), [
    ["Job", "blue", 50, 0, 1.5],
    ["Rest", "yellow", 20, 1, 1],
    ["Unsorted", "gray", 20, null, null],
    ["Scrolling", "red", 10, 0, 1 / 3],
  ]);
});

test("day slices use actual hours and have no weekly comparisons", () => {
  const chart = buildTimeRing([dayRow("Walk", 1), dayRow("Work", 3), { ...dayRow("Planned", 0), planned: 2 }]);
  assert.equal(chart.total, 4);
  assert.deepEqual(chart.slices, [
    { id: "Work", name: "Work", color: "blue", hours: 3, pct: 75, lastWeek: null, avg: null },
    { id: "Walk", name: "Walk", color: "blue", hours: 1, pct: 25, lastWeek: null, avg: null },
  ]);
});

test("a sole day child with a different color replaces its parent group", () => {
  const child = { ...dayRow("doomscroll", 1), name: "Doomscroll", color: "red" };
  const parent = { ...dayRow("break", 1), name: "Break", color: "yellow", children: [child] };
  assert.deepEqual(buildTimeRing([parent]), {
    total: 1,
    slices: [{ id: "doomscroll", name: "Doomscroll", color: "red", hours: 1, pct: 100, lastWeek: null, avg: null }],
  });
});

test("a period with only unlogged or planned time has no slices or paths", () => {
  assert.deepEqual(buildTimeRing([dayRow("unaccounted", 24), { ...dayRow("Planned", 0), planned: 2 }]), { total: 0, slices: [] });
  assert.deepEqual(donutPaths([]), []);
});

test("one slice draws a full ring with an oppositely wound hole and no padding", () => {
  const paths = donutPaths([{ pct: 100 }], { innerRadius: 4, outerRadius: 8 });
  assert.deepEqual(paths, ["M 0 -8 A 8 8 0 0 1 0 8 A 8 8 0 0 1 0 -8 Z M 0 -4 A 4 4 0 0 0 0 4 A 4 4 0 0 0 0 -4 Z"]);
});

test("multiple slices start at the top, run clockwise, and leave a gap", () => {
  const [major, minor] = donutPaths([{ pct: 75 }, { pct: 25 }], { innerRadius: 4, outerRadius: 8 });
  const [, startX, startY] = major.split(" ");
  const startAngle = Math.atan2(Number(startX), -Number(startY)) * 180 / Math.PI;
  assert.ok(Math.abs(startAngle - 1.5) < 1e-8);
  assert.match(major, / A 8 8 0 1 1 .* L .* A 4 4 0 1 0 .* Z$/);
  assert.match(minor, / A 8 8 0 0 1 [^ ]+ -7\.99.* L /);
});

test("padding shrinks so tiny slices still have a forward arc", () => {
  const [, tiny] = donutPaths([{ pct: 99.9 }, { pct: 0.1 }]);
  const [, startX, , , , , , , , endX] = tiny.split(" ");
  assert.ok(Number(startX) < Number(endX));
  assert.ok(Number(endX) < 0);
});
