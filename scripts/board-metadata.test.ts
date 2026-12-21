import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readBoardMetadata, updateBoardMetadata } from "../src/lib/board-metadata.ts";
import type { Card, Project } from "../src/lib/board-shared.ts";
import { cardLabels, matchingBoardCards, sameBoardFilters, type BoardFilters } from "../src/lib/board-views.ts";

const taskId = "de305d54-75b4-431b-adb2-eb6b9e546014";
const cards: Card[] = [
  { id: taskId, source: "task", title: "Review board", column: "week", status: "This week", area: "Work", projectId: "one", sort: 1 },
  { id: "two", source: "agent", title: "Review plans", column: "waiting", status: "Waiting", area: "Work", projectId: "two", sort: 2 },
  { id: "three", source: "task", title: "Review docs", column: "week", status: "This week", area: "Work", projectId: "one", sort: 3 },
];
const projects = new Map<string, Project>();
const all: BoardFilters = { scope: null, query: "", column: "", labelId: "" };

test("a board-wide label is reused across projects and can be removed from one card", t => {
  useMetadataFile(t);
  assert.deepEqual(readBoardMetadata(false), { labels: [], assignments: {}, views: [] });
  const { labels: [review] } = updateBoardMetadata(false, { action: "label", name: "  Review  " }, taskId.replaceAll("-", ""));
  updateBoardMetadata(false, { action: "label", name: "review" }, "two");
  updateBoardMetadata(false, { action: "label", labelId: review.id, assigned: true }, "two");

  const metadata = readBoardMetadata(false);
  assert.deepEqual(metadata.labels, [review]);
  assert.equal(review.name, "Review");
  assert.deepEqual(cardLabels(metadata, taskId), [review]);
  assert.deepEqual(matchingBoardCards(cards, projects, { ...all, labelId: review.id }, metadata), cards.slice(0, 2));

  const removed = updateBoardMetadata(false, { action: "label", labelId: review.id, assigned: false }, "two");
  assert.deepEqual(cardLabels(removed, "two"), []);
  assert.deepEqual(cardLabels(removed, taskId), [review]);
  assert.deepEqual(removed.labels, [review]);
});

test("saved views round-trip search, scope, column and label together and can be deleted", t => {
  useMetadataFile(t);
  const { labels: [review] } = updateBoardMetadata(false, { action: "label", name: "Review" }, taskId);
  updateBoardMetadata(false, { action: "label", labelId: review.id, assigned: true }, "two");
  const filters: BoardFilters = { scope: "project:one", query: "review", column: "week", labelId: review.id };
  updateBoardMetadata(false, { action: "save-view", name: "  Weekly reviews  ", filters });

  const metadata = readBoardMetadata(false);
  const [view] = metadata.views;
  assert.equal(view.name, "Weekly reviews");
  assert.deepEqual(view.filters, filters);
  assert.equal(sameBoardFilters(view.filters, filters), true);
  assert.equal(sameBoardFilters(view.filters, all), false);
  assert.deepEqual(matchingBoardCards(cards, projects, view.filters, metadata), [cards[0]]);
  assert.deepEqual(matchingBoardCards(cards, projects, { ...view.filters, query: "plans" }, metadata), []);
  assert.deepEqual(matchingBoardCards(cards, projects, { ...view.filters, column: "waiting" }, metadata), []);

  assert.throws(() => updateBoardMetadata(false, { action: "save-view", name: "weekly reviews", filters }), /already has that name/);
  assert.throws(() => updateBoardMetadata(false, { action: "save-view", name: "Unknown", filters: { ...filters, labelId: "unknown" } }), /Invalid view filters/);
  updateBoardMetadata(false, { action: "delete-view", id: view.id });
  assert.deepEqual(readBoardMetadata(false).views, []);
  assert.deepEqual(readBoardMetadata(false).labels, [review]);
});

test("sample edits do not persist to the live metadata file", t => {
  useMetadataFile(t);
  updateBoardMetadata(true, { action: "label", name: "Sample" }, "s1");
  assert.equal(cardLabels(readBoardMetadata(true), "s1")[0].name, "Sample");
  assert.deepEqual(readBoardMetadata(false).labels, []);
});

test("saved views preserve the command palette's individual agent filter", t => {
  useMetadataFile(t);
  const filters = { ...all, scope: "agent:Claude Code" };
  const metadata = updateBoardMetadata(false, { action: "save-view", name: "Claude Code", filters });
  assert.deepEqual(metadata.views[0].filters, filters);
  assert.equal(sameBoardFilters(metadata.views[0].filters, all), false);

  const agentCard: Card = { ...cards[1], agent: "Claude Code" };
  assert.deepEqual(matchingBoardCards([...cards, agentCard], projects, metadata.views[0].filters, metadata), [agentCard]);
});

function useMetadataFile(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "board-metadata-"));
  const key = "COMMAND_CENTER_BOARD_METADATA_PATH";
  const previous = process.env[key];
  process.env[key] = join(dir, "board-metadata.json");
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
    rmSync(dir, { recursive: true, force: true });
  });
}
