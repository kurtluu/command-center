import { isDueDate, type Column } from "./board-shared.ts";
import { addDays, isoDate, localDateOf, mondayOf, parseIsoDate, shortDate, zonedToUtc, type LocalDate } from "./time.ts";

const CYCLE_COUNT = 6;

export type CycleDates = { createdAt?: string; completedAt?: string };
export type CardCycle = { start: string | null; carriedOver: boolean };
export type CycleVelocity = { start: string; done: number };

function cycleStart(day: LocalDate) {
  return isoDate(mondayOf(day));
}

function dateInZone(value: string | undefined, tz: string, now: number) {
  if (!value) return null;
  if (value.length === 10) {
    return isDueDate(value) && value <= isoDate(localDateOf(now, tz)) ? parseIsoDate(value) : null;
  }
  if (!/(Z|[+-]\d{2}:\d{2})$/.test(value) || !isDueDate(value.slice(0, 10))) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp <= now ? localDateOf(timestamp, tz) : null;
}

export function cardCycle(card: CycleDates & { column: Column }, now: number, tz: string): CardCycle {
  if (card.column === "done") {
    const completed = dateInZone(card.completedAt, tz, now);
    return { start: completed ? cycleStart(completed) : null, carriedOver: false };
  }
  const current = cycleStart(localDateOf(now, tz));
  const created = dateInZone(card.createdAt, tz, now);
  return { start: current, carriedOver: created !== null && cycleStart(created) < current };
}

function oldestCycle(now: number, tz: string) {
  return addDays(mondayOf(localDateOf(now, tz)), -7 * (CYCLE_COUNT - 1));
}

export function cycleHistorySince(now: number, tz: string) {
  // Allow for date-only source values stored at midnight outside the board's zone.
  return zonedToUtc(addDays(oldestCycle(now, tz), -1), tz);
}

export function cycleVelocity(cards: readonly (CycleDates & { column: Column })[], now: number, tz: string): CycleVelocity[] {
  const first = oldestCycle(now, tz);
  const cycles = Array.from({ length: CYCLE_COUNT }, (_, i) => ({ start: isoDate(addDays(first, 7 * i)), done: 0 }));
  const byStart = new Map(cycles.map(cycle => [cycle.start, cycle]));
  for (const card of cards) {
    if (card.column !== "done") continue;
    const { start } = cardCycle(card, now, tz);
    const cycle = start && byStart.get(start);
    if (cycle) cycle.done++;
  }
  return cycles;
}

export function cycleLabel(start: string) {
  const day = parseIsoDate(start)!;
  return `${shortDate(day)} – ${shortDate(addDays(day, 6))}`;
}
