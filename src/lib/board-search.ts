import type { Card, Column, Project } from "./board-shared.ts";

export type CardScope = { kind: "all" | "agents" | "apps" } | { kind: "area" | "project" | "agent"; value: string };

export function parseFilter(value: string | null): CardScope {
  if (value === "agents" || value === "apps") return { kind: value };
  const [kind, ...parts] = (value ?? "").split(":");
  return (kind === "area" || kind === "project" || kind === "agent") && parts.join(":")
    ? { kind, value: parts.join(":") }
    : { kind: "all" };
}

export const filterKey = (scope: CardScope) =>
  "value" in scope ? `${scope.kind}:${scope.value}` : scope.kind === "all" ? null : scope.kind;

export function matchesCardScope(card: Card, scope: CardScope) {
  switch (scope.kind) {
    case "all": return true;
    case "agents": return card.source === "agent";
    case "agent": return card.agent === scope.value;
    case "apps": return card.source === "app";
    case "area": return card.area === scope.value || (scope.value === "Unsorted" && !card.area);
    case "project": return card.projectId === scope.value;
  }
}

export function findBoardCards(
  cards: Card[], projects: ReadonlyMap<string, Project>, query: string,
  scope: CardScope = { kind: "all" }, column: Column | "" = "",
) {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return cards.filter(card => {
    if (!matchesCardScope(card, scope) || (column && card.column !== column)) return false;
    if (!words.length) return true;
    const project = card.projectId ? projects.get(card.projectId)?.name : undefined;
    const fields = [card.title, card.subtitle, card.area, project, card.agent, card.status].join(" ").toLowerCase();
    return words.every(word => fields.includes(word));
  });
}
