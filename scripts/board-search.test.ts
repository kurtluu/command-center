import assert from "node:assert/strict";
import { test } from "node:test";
import { findBoardCards } from "../src/lib/board-search.ts";
import type { Card, Project } from "../src/lib/board-shared.ts";

const cards: Card[] = [
  { id: "1", source: "task", title: "Review notes", column: "week", status: "This week", area: "Work", projectId: "p", sort: 1 },
  { id: "2", source: "agent", title: "Research tools", column: "waiting", status: "Needs review", area: null, projectId: null, agent: "Aifred", sort: 2 },
  { id: "3", source: "app", title: "Example Labs", subtitle: "Software Engineer", column: "done", status: "Rejected", area: "Work", projectId: null, sort: 3 },
];
const projects = new Map<string, Project>([["p", { id: "p", name: "Nightshift", area: "Work", active: true, color: "", link: null, url: "" }]]);

test("search matches case-insensitive partial words across card fields", () => {
  assert.deepEqual(findBoardCards(cards, projects, " NIGHT  noTes "), [cards[0]]);
  assert.deepEqual(findBoardCards(cards, projects, "aifred review"), [cards[1]]);
  assert.deepEqual(findBoardCards(cards, projects, "engineer rejected"), [cards[2]]);
  assert.deepEqual(findBoardCards(cards, projects, "notes aifred"), []);
});

test("search and column state compose with existing board scopes", () => {
  assert.deepEqual(findBoardCards(cards, projects, "review", { kind: "agents" }, "waiting"), [cards[1]]);
  assert.deepEqual(findBoardCards(cards, projects, "review", { kind: "agents" }, "week"), []);
  assert.deepEqual(findBoardCards(cards, projects, "", { kind: "area", value: "Unsorted" }), [cards[1]]);
  assert.deepEqual(findBoardCards(cards, projects, "", { kind: "project", value: "p" }), [cards[0]]);
  assert.deepEqual(findBoardCards(cards, projects, "", { kind: "agent", value: "Aifred" }), [cards[1]]);
  assert.deepEqual(findBoardCards(cards, projects, "", { kind: "agent", value: "Claude Code" }), []);
  assert.deepEqual(findBoardCards(cards, projects, "", { kind: "apps" }), [cards[2]]);
  assert.deepEqual(findBoardCards(cards, projects, "", { kind: "area", value: "Work" }), [cards[0], cards[2]]);
});

test("unscoped jump results include cards hidden by board filters, including done", () => {
  assert.deepEqual(findBoardCards(cards, projects, "   "), cards);
  assert.deepEqual(findBoardCards(cards, projects, "example"), [cards[2]]);
});
