import { taskCardFields } from "./board-notion.ts";
import { sampleBoard } from "./board-sample.ts";
import { COLUMNS, PRIORITIES, isDueDate, type Column, type Priority } from "./board-shared.ts";
import { loadConfig } from "./config.ts";
import { hasNotion, queryDataSource } from "./notion.ts";
import { isRunning } from "./run-state.ts";
import { isoDate, localDateOf } from "./time.ts";
import type { AppConfig } from "./types.ts";

type ActiveColumn = "doing" | "waiting" | "week";
export type StandupCard = {
  id: string;
  title: string;
  column: Column;
  priority?: Priority;
  due?: string;
  lastEditedAt: number;
  interrupted?: boolean;
};
export type StalledCard = StandupCard & {
  column: ActiveColumn;
  overdueDays: number;
  idleDays: number | null;
  reason: string;
};
export type StandupConfig = {
  at?: string;
  windowHours?: number;
  staleDays?: Partial<Record<ActiveColumn, number>>;
  maxCards?: number;
};
export type StandupDigest = { date: string; stalled: StalledCard[]; count: number; text: string | null };

export const DEFAULT_STANDUP = {
  at: "09:00", windowHours: 3, staleDays: { doing: 2, waiting: 2, week: 5 }, maxCards: 5,
};
const DAY = 86_400_000;
const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
const priorityRank = (card: StandupCard) => card.priority ? PRIORITIES.indexOf(card.priority) : PRIORITIES.length;

export function findStalledCards(cards: StandupCard[], now: number, tz: string, cfg?: StandupConfig): StalledCard[] {
  const staleDays = { ...DEFAULT_STANDUP.staleDays, ...cfg?.staleDays };
  const today = isoDate(localDateOf(now, tz));
  const stalled: StalledCard[] = [];
  for (const card of cards) {
    const { column, due, lastEditedAt, interrupted } = card;
    if (column !== "doing" && column !== "waiting" && column !== "week") continue;
    const overdueDays = isDueDate(due) && due < today ? (Date.parse(today) - Date.parse(due)) / DAY : 0;
    const idleDays = Number.isFinite(lastEditedAt) ? Math.max(0, Math.floor((now - lastEditedAt) / DAY)) : null;
    const reason = overdueDays ? `overdue by ${days(overdueDays)}` : interrupted ? "run interrupted"
      : idleDays !== null && idleDays >= staleDays[column] ? `idle for ${days(idleDays)}` : null;
    if (reason) stalled.push({ ...card, column, overdueDays, idleDays, reason });
  }
  return stalled.sort((a, b) => b.overdueDays - a.overdueDays
    || Number(!!b.interrupted) - Number(!!a.interrupted)
    || priorityRank(a) - priorityRank(b)
    || (b.idleDays ?? -1) - (a.idleDays ?? -1));
}

export function formatStandupDigest(stalled: StalledCard[], now: number, tz: string, maxCards = DEFAULT_STANDUP.maxCards): string | null {
  if (!stalled.length) return null;
  const date = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(now);
  const lines = [`Morning standup (${date}): ${stalled.length} stalled card${stalled.length === 1 ? "" : "s"}`];
  const shown = stalled.slice(0, maxCards);
  for (const card of shown) {
    const label = COLUMNS.find(column => column.id === card.column)?.name;
    lines.push(`- [${label}] ${card.title} — ${card.reason}${card.priority ? ` (${card.priority})` : ""}`);
  }
  if (shown.length < stalled.length) lines.push(`+${stalled.length - shown.length} more on the board`);
  return lines.join("\n");
}

export async function buildStandupDigest(
  now = Date.now(), config: AppConfig = loadConfig(), { inProcess = true }: { inProcess?: boolean } = {},
): Promise<StandupDigest> {
  const { timezone } = config;
  const tasks = config.board?.notion.tasks;
  const cfg = config.alerts?.standup || undefined;
  const cards: StandupCard[] = hasNotion() && tasks
    ? (await queryDataSource(tasks)).map(page => {
      const { id, title, column, priority, due, lastEditedAt, interrupted } = taskCardFields(page, { inProcess });
      return { id, title, column, priority, due, lastEditedAt, interrupted };
    })
    : sampleBoard().cards.map(({ id, title, column, priority, due, sort, status }) => ({
      id, title, column, priority, due,
      // Untouched sample cards are seeded with ordinal positions, not edit timestamps.
      lastEditedAt: sort < 0 ? -sort : NaN,
      interrupted: inProcess && status === "Running" && !isRunning(id),
    }));
  const stalled = findStalledCards(cards, now, timezone, cfg);
  return { date: isoDate(localDateOf(now, timezone)), stalled, count: stalled.length, text: formatStandupDigest(stalled, now, timezone, cfg?.maxCards) };
}
