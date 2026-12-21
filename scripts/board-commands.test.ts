import assert from "node:assert/strict";
import { test } from "node:test";
import { matchBoardCommands, type BoardCommand } from "../src/lib/board-commands.ts";

const run = () => {};
const commands: BoardCommand[] = [
  { id: "new-card", label: "New card", detail: "Create", keywords: "add task issue", run },
  { id: "project", label: "Filter by project: Nightshift", detail: "Side Projects", run },
  { id: "card", label: "Review notes", detail: "Open card · This week · Nightshift", keywords: "Aifred", run },
  { id: "column", label: "Show column: This week", detail: "Board filter", run },
];
const matches = (query: string) => matchBoardCommands(commands, query).map(command => command.id);

test("command search handles partial words across labels, descriptions, and aliases", () => {
  assert.deepEqual(matches("  IsSue  ADD "), ["new-card"]);
  assert.deepEqual(matches(" aIf  night "), ["card"]);
  assert.deepEqual(matches("week column"), ["column"]);
  assert.deepEqual(matches("review missing"), []);
});

test("command search prefers label matches over metadata, and preserves empty-query order", () => {
  assert.deepEqual(matches("nightshift"), ["project", "card"]);
  assert.deepEqual(matches("  "), ["new-card", "project", "card", "column"]);
});
