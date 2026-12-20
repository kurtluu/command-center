import { isDueDate, type Card, type Project } from "./board-shared.ts";

export type RoadmapCard = Pick<Card, "id" | "projectId" | "title" | "column" | "start" | "end" | "due">;
type Milestone = { id: string; title: string; done: boolean };

type RoadmapRow = {
  project: Project;
  total: number;
  done: number;
  start: number | null;
  end: number | null;
  milestones: { day: number; cards: Milestone[] }[];
};

export const DAY_MS = 86_400_000;

function day(value: string | undefined): number | null {
  const date = value?.slice(0, 10);
  return isDueDate(date) ? Date.parse(`${date}T00:00:00Z`) / DAY_MS : null;
}

export function buildRoadmap(projects: readonly Project[], cards: readonly RoadmapCard[]) {
  const linked = new Map<string, RoadmapCard[]>();
  for (const card of cards) {
    if (!card.projectId) continue;
    const group = linked.get(card.projectId);
    if (group) group.push(card);
    else linked.set(card.projectId, [card]);
  }

  let first = Infinity;
  let last = -Infinity;
  const rows = projects.map((project): RoadmapRow => {
    const group = linked.get(project.id) ?? [];
    let done = 0;
    let start = Infinity;
    let end = -Infinity;
    const milestones = new Map<number, Milestone[]>();

    for (const card of group) {
      const complete = card.column === "done";
      if (complete) done++;
      const due = day(card.due);
      for (const date of [day(card.start), day(card.end), due]) {
        if (date === null) continue;
        start = Math.min(start, date);
        end = Math.max(end, date);
      }
      if (due !== null) {
        const item = { id: card.id, title: card.title, done: complete };
        const group = milestones.get(due);
        if (group) group.push(item);
        else milestones.set(due, [item]);
      }
    }

    first = Math.min(first, start);
    last = Math.max(last, end);
    return {
      project, total: group.length, done,
      start: start === Infinity ? null : start,
      end: end === -Infinity ? null : end,
      milestones: [...milestones].sort(([a], [b]) => a - b).map(([day, cards]) => ({ day, cards })),
    };
  }).sort((a, b) =>
    Number(b.project.active) - Number(a.project.active)
    || (a.start ?? Infinity) - (b.start ?? Infinity)
    || a.project.name.localeCompare(b.project.name),
  );

  return { rows, range: first === Infinity ? null : { start: first, end: last } };
}
