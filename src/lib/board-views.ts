import { filterKey, findBoardCards, parseFilter } from "./board-search.ts";
import type { Card, Column, Project } from "./board-shared.ts";

export type BoardLabel = { id: string; name: string };
export type BoardFilters = { scope: string | null; query: string; column: Column | ""; labelId: string };
export type SavedBoardView = { id: string; name: string; filters: BoardFilters };
export type BoardMetadata = {
  labels: BoardLabel[];
  assignments: Record<string, string[]>;
  views: SavedBoardView[];
};

export type LabelChange = { name: string } | { labelId: string; assigned: boolean };
export type BoardMetadataChange =
  | ({ action: "label"; cardId: string } & LabelChange)
  | { action: "save-view"; name: string; filters: BoardFilters }
  | { action: "delete-view"; id: string };

export const BOARD_NAME_LIMIT = 48;

export function emptyBoardMetadata(): BoardMetadata {
  return { labels: [], assignments: {}, views: [] };
}

export function boardCardKey(id: string) {
  return /^[0-9a-f-]{32,36}$/i.test(id) ? id.replaceAll("-", "").toLowerCase() : id;
}

export function cardLabelIds(metadata: BoardMetadata, id: string): string[] {
  const key = boardCardKey(id);
  return Object.hasOwn(metadata.assignments, key) ? metadata.assignments[key] : [];
}

export function cardLabels(metadata: BoardMetadata, id: string): BoardLabel[] {
  const assigned = cardLabelIds(metadata, id);
  return metadata.labels.filter(label => assigned.includes(label.id));
}

export function matchingBoardCards(cards: Card[], projects: ReadonlyMap<string, Project>, filters: BoardFilters, metadata: BoardMetadata) {
  const { scope, query, column, labelId } = filters;
  const candidates = labelId ? cards.filter(card => cardLabelIds(metadata, card.id).includes(labelId)) : cards;
  return findBoardCards(candidates, projects, query, parseFilter(scope), column);
}

export function sameBoardFilters(a: BoardFilters, b: BoardFilters) {
  return filterKey(parseFilter(a.scope)) === filterKey(parseFilter(b.scope))
    && a.query === b.query && a.column === b.column && a.labelId === b.labelId;
}
