import assert from "node:assert/strict";
import { test } from "node:test";
import { boardSelection, bulkCardRequest, canBulkEdit } from "../src/lib/board-bulk.ts";
import type { Card } from "../src/lib/board-shared.ts";

const card: Card = {
  id: "task-1", source: "agent", title: "Review notes", column: "week", status: "This week",
  area: "Personal", projectId: "project-1", agent: "Aifred", sort: 1,
};

test("selection toggles without mutating prior state and can retain failed cards", () => {
  const first = new Set(["a"]);
  const both = boardSelection(first, { type: "toggle", id: "b" });
  assert.deepEqual([...first], ["a"]);
  assert.deepEqual([...both], ["a", "b"]);
  assert.deepEqual([...boardSelection(both, { type: "toggle", id: "b" })], ["a"]);
  const remaining = boardSelection(both, { type: "remove", ids: ["a", "missing"] });
  assert.deepEqual([...remaining], ["b"]);
  assert.deepEqual([...boardSelection(remaining, { type: "clear" })], []);
});

test("bulk requests use per-card endpoints and change only the requested fields", () => {
  assert.deepEqual(bulkCardRequest(card, { kind: "column", column: "done" }), {
    url: "/api/board/move", method: "POST", body: { id: card.id, column: "done" },
  });
  assert.deepEqual(bulkCardRequest(card, { kind: "agent", agent: "Linus" }), {
    url: "/api/board", method: "PATCH", body: { id: card.id, agent: "Linus" },
  });
  assert.deepEqual(bulkCardRequest(card, { kind: "agent", agent: null }), {
    url: "/api/board", method: "PATCH", body: { id: card.id, agent: null },
  });
  assert.deepEqual(bulkCardRequest(card, { kind: "project", project: { id: "project-2", area: "Work" } }), {
    url: "/api/board", method: "PATCH", body: { id: card.id, projectId: "project-2", area: "Work" },
  });
  assert.deepEqual(bulkCardRequest(card, { kind: "project", project: { id: "project-2", area: null } })?.body,
    { id: card.id, projectId: "project-2" });
  assert.deepEqual(bulkCardRequest(card, { kind: "delete" }), {
    url: "/api/board/delete", method: "POST", body: { id: card.id },
  });
});

test("bulk unlinking saves the displayed area, which may be inherited from the project", () => {
  assert.deepEqual(bulkCardRequest(card, { kind: "project", project: null })?.body,
    { id: card.id, projectId: null, area: "Personal" });
  assert.deepEqual(bulkCardRequest({ ...card, area: null }, { kind: "project", project: null })?.body,
    { id: card.id, projectId: null });
});

test("bulk requests skip no-op changes, applications, and running cards", () => {
  assert.equal(bulkCardRequest(card, { kind: "column", column: "week" }), null);
  assert.equal(bulkCardRequest(card, { kind: "agent", agent: "Aifred" }), null);
  assert.equal(bulkCardRequest(card, { kind: "project", project: { id: "project-1", area: card.area } }), null);
  for (const unavailable of [{ ...card, source: "app" as const }, { ...card, status: "Running" }, { ...card, canCancelRun: true }]) {
    assert.equal(canBulkEdit(unavailable), false);
    assert.equal(bulkCardRequest(unavailable, { kind: "delete" }), null);
  }
});
