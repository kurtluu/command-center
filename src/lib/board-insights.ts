import { readActivity, readEstimate } from "./board-activity.ts";
import { parseInsightWeeks, type BoardInsightsPayload, type CompletedInsightCard, type CycleBasis, type InsightWeeks } from "./board-insights-shared.ts";
import { STATUS_TO_COLUMN, TASK_PROPERTIES as P, taskEstimate } from "./board-notion.ts";
import { sampleBoard } from "./board-sample.ts";
import { cardTitle, normalizeAgent, type Card, type CardActivity } from "./board-shared.ts";
import { loadConfig } from "./config.ts";
import { hasNotion, queryDataSource, read, type NotionPage } from "./notion.ts";
import { addDays, isoDate, localDateOf, mondayOf, parseIsoDate, zonedToUtc } from "./time.ts";

export { parseInsightWeeks } from "./board-insights-shared.ts";
export type { BoardInsightsPayload, CompletedInsightCard, InsightWeeks } from "./board-insights-shared.ts";

const taskActivityKey = (id: string) => id.replaceAll("-", "").toLowerCase();

function columnOfStatus(status: string): string | undefined {
  return STATUS_TO_COLUMN[status] ?? (status.toLowerCase() === "done" ? "done" : undefined);
}

/**
 * Extracts completion timestamp and cycle time from a card's activity log plus fallback metadata.
 * Prefers actual `In progress`/`Running` -> `Done` transitions; falls back to `Waiting` or `createdAt`.
 */
export function extractCardCycle(
  activities: readonly CardActivity[],
  fallback: { completedAt?: string; completedDate?: string | null; createdAt?: string; lastEditedAt?: string; timezone: string },
): { completedAt: string; startedAt: string | null; cycleDays: number | null; cycleBasis: CycleBasis | null } | null {
  const transitions = activities
    .filter((entry): entry is Extract<CardActivity, { kind: "status" }> => entry.kind === "status" && !Number.isNaN(Date.parse(entry.at)))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  let doneTransition: Extract<CardActivity, { kind: "status" }> | undefined;
  for (let i = transitions.length - 1; i >= 0; i--) {
    if (columnOfStatus(transitions[i].to) === "done") {
      doneTransition = transitions[i];
      break;
    }
  }

  let completedAt = doneTransition?.at ?? fallback.completedAt;
  if (!completedAt && fallback.completedDate) {
    if (fallback.completedDate.includes("T")) {
      if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(fallback.completedDate)) {
        const parsedMs = Date.parse(fallback.completedDate);
        if (!Number.isNaN(parsedMs)) completedAt = new Date(parsedMs).toISOString();
      } else {
        const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(fallback.completedDate);
        const parsed = match ? parseIsoDate(match[1]) : null;
        if (parsed && match) {
          completedAt = new Date(zonedToUtc(parsed, fallback.timezone, Number(match[2]), Number(match[3]))).toISOString();
        }
      }
    } else {
      const dateStr = fallback.completedDate.slice(0, 10);
      const parsed = parseIsoDate(dateStr);
      if (parsed) {
        const createdMs = fallback.createdAt ? Date.parse(fallback.createdAt) : NaN;
        const noonMs = zonedToUtc(parsed, fallback.timezone, 12, 0);
        if (!Number.isNaN(createdMs) && isoDate(localDateOf(createdMs, fallback.timezone)) === dateStr && createdMs > noonMs) {
          completedAt = new Date(createdMs).toISOString();
        } else {
          completedAt = new Date(noonMs).toISOString();
        }
      }
    }
  }
  if (!completedAt) completedAt = fallback.lastEditedAt;
  if (!completedAt) return null;

  const completedMs = Date.parse(completedAt);
  if (Number.isNaN(completedMs)) return null;

  const beforeDone = transitions.filter(entry => Date.parse(entry.at) <= completedMs);
  const firstDoing = beforeDone.find(entry => columnOfStatus(entry.to) === "doing");
  const startedInDoing = !firstDoing && beforeDone.some(entry => columnOfStatus(entry.from) === "doing");
  const firstWaiting = beforeDone.find(entry => columnOfStatus(entry.to) === "waiting");
  const startTransition = firstDoing ?? (startedInDoing ? undefined : firstWaiting);

  let startedAt: string | null = null;
  let cycleBasis: CycleBasis | null = null;
  if (startTransition) {
    startedAt = startTransition.at;
    cycleBasis = "started";
  } else if (fallback.createdAt) {
    const createdMs = Date.parse(fallback.createdAt);
    if (!Number.isNaN(createdMs) && createdMs <= completedMs) {
      startedAt = fallback.createdAt;
      cycleBasis = "created";
    }
  }

  const cycleDays = startedAt
    ? Math.round(Math.max(0, (completedMs - Date.parse(startedAt)) / 86_400_000) * 100) / 100
    : null;

  return { completedAt, startedAt, cycleDays, cycleBasis };
}

type SampleHistorySeed = {
  id: string;
  title: string;
  source: Card["source"];
  agent?: Card["agent"];
  area: string | null;
  projectId: string | null;
  estimate?: number;
  daysAgoCompleted: number;
  cycleDays: number;
  cycleBasis: CycleBasis;
};

const SAMPLE_HISTORY_SEEDS: SampleHistorySeed[] = [
  { id: "sh-1", title: "Weekly calendar pace markers", source: "task", area: "Side Projects", projectId: "p-cc", estimate: 5, daysAgoCompleted: 4, cycleDays: 2.3, cycleBasis: "started" },
  { id: "sh-2", title: "Update portfolio hero copy", source: "task", area: "Portfolio", projectId: "p-pf", estimate: 2, daysAgoCompleted: 6, cycleDays: 0.8, cycleBasis: "started" },
  { id: "sh-3", title: "Prep system design rubric", source: "agent", agent: "Claude Code", area: "Job Search", projectId: null, estimate: 3, daysAgoCompleted: 9, cycleDays: 1.4, cycleBasis: "started" },
  { id: "sh-4", title: "Add card search and jump dialog", source: "agent", agent: "Linus", area: "Side Projects", projectId: "p-cc", estimate: 5, daysAgoCompleted: 11, cycleDays: 2.8, cycleBasis: "started" },
  { id: "sh-5", title: "Schedule dental cleaning", source: "task", area: "Personal", projectId: null, estimate: 1, daysAgoCompleted: 13, cycleDays: 0.4, cycleBasis: "created" },
  { id: "sh-6", title: "Nightshift summary prompt tuning", source: "agent", agent: "Aifred", area: "Vault / AI", projectId: "p-ns", estimate: 3, daysAgoCompleted: 17, cycleDays: 1.9, cycleBasis: "started" },
  { id: "sh-7", title: "Split card into sub-cards modal", source: "agent", agent: "Linus", area: "Side Projects", projectId: "p-cc", estimate: 8, daysAgoCompleted: 20, cycleDays: 4.1, cycleBasis: "started" },
  { id: "sh-8", title: "Mock behavioral Q&A bank", source: "task", area: "Job Search", projectId: null, estimate: 3, daysAgoCompleted: 24, cycleDays: 1.6, cycleBasis: "started" },
  { id: "sh-9", title: "Card image attachments", source: "agent", agent: "Claude Code", area: "Side Projects", projectId: "p-cc", estimate: 5, daysAgoCompleted: 27, cycleDays: 3.2, cycleBasis: "started" },
  { id: "sh-10", title: "Audit Aifred memory notes", source: "task", area: "Vault / AI", projectId: "p-hm", estimate: 2, daysAgoCompleted: 31, cycleDays: 1.1, cycleBasis: "started" },
  { id: "sh-11", title: "Portfolio responsive nav fixes", source: "task", area: "Portfolio", projectId: "p-pf", estimate: 2, daysAgoCompleted: 34, cycleDays: 0.9, cycleBasis: "started" },
  { id: "sh-12", title: "Auto-update preflight script", source: "agent", agent: "Antigravity", area: "Side Projects", projectId: "p-cc", estimate: 5, daysAgoCompleted: 38, cycleDays: 2.5, cycleBasis: "started" },
  { id: "sh-13", title: "Resume tailoring for FDE roles", source: "task", area: "Job Search", projectId: null, estimate: 3, daysAgoCompleted: 43, cycleDays: 2.1, cycleBasis: "created" },
  { id: "sh-14", title: "Drift alert snooze controls", source: "agent", agent: "Aifred", area: "Side Projects", projectId: "p-cc", estimate: 5, daysAgoCompleted: 47, cycleDays: 3.5, cycleBasis: "started" },
  { id: "sh-15", title: "Clean up archived projects", source: "task", area: "Personal", projectId: null, estimate: 1, daysAgoCompleted: 53, cycleDays: 0.6, cycleBasis: "created" },
];

function buildSampleCompleted(timezone: string, nowMs: number): CompletedInsightCard[] {
  const board = sampleBoard();
  const liveDone: CompletedInsightCard[] = [];
  for (const card of board.cards) {
    if (card.column !== "done") continue;
    const activities = readActivity(card.id, true);
    const hasDoneTransition = activities.some(
      entry => entry.kind === "status" && columnOfStatus(entry.to) === "done" && !Number.isNaN(Date.parse(entry.at)),
    );
    const cycle = extractCardCycle(activities, {
      ...(hasDoneTransition
        ? {}
        : card.completedAt
          ? card.completedAt.includes("T")
            ? { completedAt: card.completedAt, createdAt: card.createdAt }
            : { completedDate: card.completedAt }
          : {
              completedAt: new Date(nowMs - 2 * 86_400_000).toISOString(),
              createdAt: new Date(nowMs - 4 * 86_400_000).toISOString(),
            }),
      timezone,
    });
    if (!cycle) continue;
    liveDone.push({
      id: card.id,
      title: card.title,
      source: card.source,
      ...(card.agent ? { agent: card.agent } : {}),
      area: card.area,
      projectId: card.projectId,
      estimate: card.estimate,
      ...cycle,
    });
  }

  const historical: CompletedInsightCard[] = SAMPLE_HISTORY_SEEDS.map(seed => {
    const completedMs = nowMs - seed.daysAgoCompleted * 86_400_000;
    const startedMs = completedMs - seed.cycleDays * 86_400_000;
    return {
      id: seed.id,
      title: seed.title,
      source: seed.source,
      ...(seed.agent ? { agent: seed.agent } : {}),
      area: seed.area,
      projectId: seed.projectId,
      estimate: seed.estimate,
      completedAt: new Date(completedMs).toISOString(),
      startedAt: new Date(startedMs).toISOString(),
      cycleDays: seed.cycleDays,
      cycleBasis: seed.cycleBasis,
    };
  });

  return [...liveDone, ...historical];
}

function pageEstimate(page: NotionPage): number | undefined {
  return P.estimate in page.properties
    ? taskEstimate(page)
    : readEstimate(taskActivityKey(page.id), false);
}

/**
 * Strictly read-only query for completed cards over the last `weeks` weeks, used by the Insights view.
 */
export async function getBoardInsights(weeksInput?: unknown, nowMs = Date.now()): Promise<BoardInsightsPayload> {
  const config = loadConfig();
  const b = config.board;
  if (!b) throw new Error("No board section in config/command-center.json");
  const weeks: InsightWeeks = parseInsightWeeks(weeksInput);
  const timezone = config.timezone;

  if (!hasNotion()) {
    return {
      source: "sample",
      timezone,
      weeks,
      generatedAt: nowMs,
      completed: buildSampleCompleted(timezone, nowMs),
    };
  }

  const currentMonday = mondayOf(localDateOf(nowMs, timezone));
  const firstMonday = addDays(currentMonday, -(weeks - 1) * 7);
  const sinceIso = new Date(zonedToUtc(addDays(firstMonday, -1), timezone)).toISOString();

  const [projectPages, donePages] = await Promise.all([
    queryDataSource(b.notion.projects),
    queryDataSource(b.notion.tasks, {
      and: [
        { property: P.status, status: { equals: "Done" } },
        { timestamp: "last_edited_time", last_edited_time: { on_or_after: sinceIso } },
      ],
    }),
  ]);

  const projectAreas = new Map(projectPages.map(p => [p.id, read.select(p, "Area")]));
  const completed: CompletedInsightCard[] = [];

  for (const page of donePages) {
    const key = taskActivityKey(page.id);
    const activities = readActivity(key, false);
    const cycle = extractCardCycle(activities, {
      completedDate: read.date(page, P.completed),
      createdAt: page.created_time,
      lastEditedAt: page.last_edited_time,
      timezone,
    });
    if (!cycle) continue;
    const projectId = read.relation(page, P.project)[0] ?? null;
    const area = read.select(page, P.area) ?? (projectId ? projectAreas.get(projectId) ?? null : null);
    const agent = normalizeAgent(read.select(page, P.agent)) as Card["agent"] | null;
    completed.push({
      id: page.id,
      title: cardTitle(read.title(page, P.name) || "(untitled)").title,
      source: agent ? "agent" : "task",
      ...(agent ? { agent } : {}),
      area,
      projectId,
      estimate: pageEstimate(page),
      ...cycle,
    });
  }

  return {
    source: "notion",
    timezone,
    weeks,
    generatedAt: nowMs,
    completed,
  };
}
