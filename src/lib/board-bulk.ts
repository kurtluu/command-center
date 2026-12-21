import type { Card, Column, Project } from "./board-shared.ts";

export type BulkEdit =
  | { kind: "column"; column: Column }
  | { kind: "agent"; agent: NonNullable<Card["agent"]> | null }
  | { kind: "project"; project: Pick<Project, "id" | "area"> | null }
  | { kind: "delete" };

export type SelectionAction =
  | { type: "toggle"; id: string }
  | { type: "remove"; ids: string[] }
  | { type: "clear" };

export function boardSelection(selection: ReadonlySet<string>, action: SelectionAction): ReadonlySet<string> {
  if (action.type === "clear") return new Set();
  const next = new Set(selection);
  if (action.type === "remove") {
    for (const id of action.ids) next.delete(id);
  } else if (!next.delete(action.id)) {
    next.add(action.id);
  }
  return next;
}

export function canBulkEdit(card: Card) {
  return card.source !== "app" && card.status !== "Running" && !card.canCancelRun;
}

export function bulkCardRequest(card: Card, edit: BulkEdit) {
  if (!canBulkEdit(card)) return null;
  const { id } = card;
  switch (edit.kind) {
    case "column":
      return card.column === edit.column ? null : {
        url: "/api/board/move", method: "POST", body: { id, column: edit.column },
      };
    case "agent":
      return (card.agent ?? null) === edit.agent ? null : {
        url: "/api/board", method: "PATCH", body: { id, agent: edit.agent },
      };
    case "project": {
      const projectId = edit.project?.id ?? null;
      if (card.projectId === projectId) return null;
      const area = edit.project ? edit.project.area : card.area;
      return { url: "/api/board", method: "PATCH", body: { id, projectId, ...(area ? { area } : {}) } };
    }
    case "delete":
      return { url: "/api/board/delete", method: "POST", body: { id } };
  }
}
