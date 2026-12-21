import { COLUMNS, type Card, type Column } from "./board-shared.ts";
import { addDays, isoDate, localDateOf, mondayOf, shortDate, zonedToUtc } from "./time.ts";

export const INSIGHT_WEEKS_OPTIONS = [4, 8, 12] as const;
export type InsightWeeks = (typeof INSIGHT_WEEKS_OPTIONS)[number];

export type CycleBasis = "started" | "created";

export type CompletedInsightCard = {
  id: string;
  title: string;
  source: Card["source"];
  agent?: Card["agent"];
  area: string | null;
  projectId: string | null;
  estimate?: number;
  completedAt: string;
  startedAt: string | null;
  cycleDays: number | null;
  cycleBasis: CycleBasis | null;
};

export type BoardInsightsPayload = {
  source: "notion" | "sample";
  timezone: string;
  weeks: InsightWeeks;
  generatedAt: number;
  completed: CompletedInsightCard[];
};

export type WeeklyInsightBucket = {
  weekStart: string;
  weekEnd: string;
  label: string;
  rangeLabel: string;
  cards: number;
  points: number;
  estimatedCards: number;
  avgCycleDays: number | null;
  medianCycleDays: number | null;
  items: CompletedInsightCard[];
};

export type ColumnPointsSummary = {
  id: Column;
  name: string;
  cards: number;
  points: number;
  estimatedCards: number;
};

export type BoardInsightsSummary = {
  weeks: WeeklyInsightBucket[];
  completedCards: number;
  completedPoints: number;
  avgCardsPerWeek: number;
  avgPointsPerWeek: number;
  medianCycleDays: number | null;
  avgCycleDays: number | null;
  startedCycleCount: number;
  totalCycleCount: number;
  wipCards: number;
  wipPoints: number;
  estimatedRatio: { estimated: number; total: number };
  columns: ColumnPointsSummary[];
};

export function parseInsightWeeks(value: unknown): InsightWeeks {
  const n = Number(value);
  return INSIGHT_WEEKS_OPTIONS.find(option => option === n) ?? 8;
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const raw = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.round(raw * 100) / 100;
}

export function average(values: number[]): number | null {
  if (!values.length) return null;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return Math.round((sum / values.length) * 100) / 100;
}

export function formatCycleDays(days: number): string {
  if (days < 1 / 24) return `${Math.max(1, Math.round(days * 24 * 60))}m`;
  if (days < 1) return `${(days * 24).toFixed(1).replace(/\.0$/, "")}h`;
  return `${days.toFixed(1).replace(/\.0$/, "")}d`;
}

export function sumPoints(cards: readonly { estimate?: number }[]): number {
  const total = cards.reduce((acc, card) => acc + (card.estimate ?? 0), 0);
  return Math.round(total * 10) / 10;
}

/**
 * Aggregates completed cards and current board cards into weekly throughput & cycle time buckets
 * over the last `weeks` Monday–Sunday weeks in `timezone`.
 */
export function summarizeBoardInsights(
  completed: readonly CompletedInsightCard[],
  boardCards: readonly Card[],
  weeks: InsightWeeks,
  timezone: string,
  nowMs = Date.now(),
): BoardInsightsSummary {
  const currentMonday = mondayOf(localDateOf(nowMs, timezone));
  const firstMonday = addDays(currentMonday, -(weeks - 1) * 7);
  const buckets: WeeklyInsightBucket[] = [];
  const bucketByStart = new Map<string, WeeklyInsightBucket>();

  for (let i = 0; i < weeks; i++) {
    const start = addDays(firstMonday, i * 7);
    const end = addDays(start, 6);
    const weekStart = isoDate(start);
    const bucket: WeeklyInsightBucket = {
      weekStart,
      weekEnd: isoDate(end),
      label: shortDate(start),
      rangeLabel: `${shortDate(start)} – ${shortDate(end)}`,
      cards: 0,
      points: 0,
      estimatedCards: 0,
      avgCycleDays: null,
      medianCycleDays: null,
      items: [],
    };
    buckets.push(bucket);
    bucketByStart.set(weekStart, bucket);
  }

  const windowStartMs = zonedToUtc(firstMonday, timezone);
  const windowEndMs = zonedToUtc(addDays(currentMonday, 7), timezone);
  const inWindow: CompletedInsightCard[] = [];

  for (const item of completed) {
    const completedMs = Date.parse(item.completedAt);
    if (Number.isNaN(completedMs) || completedMs < windowStartMs || completedMs >= windowEndMs) continue;
    const weekKey = isoDate(mondayOf(localDateOf(completedMs, timezone)));
    const bucket = bucketByStart.get(weekKey);
    if (!bucket) continue;
    bucket.items.push(item);
    bucket.cards += 1;
    if (item.estimate != null) {
      bucket.points = Math.round((bucket.points + item.estimate) * 10) / 10;
      bucket.estimatedCards += 1;
    }
    inWindow.push(item);
  }

  for (const bucket of buckets) {
    bucket.items.sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt));
    const cycles = bucket.items.map(i => i.cycleDays).filter((v): v is number => v !== null);
    bucket.avgCycleDays = average(cycles);
    bucket.medianCycleDays = median(cycles);
  }

  const allCycles = inWindow.map(i => i.cycleDays).filter((v): v is number => v !== null);
  const startedCycleCount = inWindow.filter(i => i.cycleDays !== null && i.cycleBasis === "started").length;
  const completedPoints = sumPoints(inWindow);

  const columns: ColumnPointsSummary[] = COLUMNS.map(col => {
    const colCards = boardCards.filter(c => c.column === col.id);
    return {
      id: col.id,
      name: col.name,
      cards: colCards.length,
      points: sumPoints(colCards),
      estimatedCards: colCards.filter(c => c.estimate != null).length,
    };
  });

  const wipCardsList = boardCards.filter(c => c.column === "doing" || c.column === "waiting");
  const estimatable = boardCards.filter(c => c.source !== "app");

  return {
    weeks: buckets,
    completedCards: inWindow.length,
    completedPoints,
    avgCardsPerWeek: Math.round((inWindow.length / weeks) * 10) / 10,
    avgPointsPerWeek: Math.round((completedPoints / weeks) * 10) / 10,
    medianCycleDays: median(allCycles),
    avgCycleDays: average(allCycles),
    startedCycleCount,
    totalCycleCount: allCycles.length,
    wipCards: wipCardsList.length,
    wipPoints: sumPoints(wipCardsList),
    estimatedRatio: {
      estimated: estimatable.filter(c => c.estimate != null).length,
      total: estimatable.length,
    },
    columns,
  };
}
