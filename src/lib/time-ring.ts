import type { Row } from "./dashboard.ts";
import type { DayRow } from "./day.ts";
import { UNACCOUNTED } from "./types.ts";

type TimeRow = Row | DayRow;

export type TimeSlice = {
  id: string;
  name: string;
  color: string;
  hours: number;
  pct: number;
  lastWeek: number | null;
  avg: number | null;
};

function loggedRows(rows: readonly TimeRow[]): TimeRow[] {
  return rows.flatMap(row => {
    if (row.id === UNACCOUNTED || row.actual <= 0) return [];
    if (row.children && new Set(row.children.map(child => child.color)).size > 1) {
      return loggedRows(row.children);
    }
    return [row];
  });
}

export function buildTimeRing(rows: readonly TimeRow[]) {
  const categories = loggedRows(rows).sort((a, b) => b.actual - a.actual);
  const total = categories.reduce((sum, row) => sum + row.actual, 0);
  const slices: TimeSlice[] = categories.map(row => {
    const prior = "hist" in row ? row.hist.slice(0, -1) : [];
    return {
      id: row.id,
      name: row.name,
      color: row.color,
      hours: row.actual,
      pct: row.actual / total * 100,
      lastWeek: prior.at(-1) ?? null,
      avg: prior.length ? prior.reduce((sum, hours) => sum + hours, 0) / prior.length : null,
    };
  });
  return { total, slices };
}

const TURN = Math.PI * 2;

export function donutPaths(
  slices: readonly Pick<TimeSlice, "pct">[],
  { innerRadius = 69, outerRadius = 96, paddingAngle = 3 } = {},
): string[] {
  const point = (radius: number, angle: number) => `${radius * Math.sin(angle)} ${-radius * Math.cos(angle)}`;
  if (slices.length === 1) {
    const circle = (r: number, sweep: number) =>
      `M 0 ${-r} A ${r} ${r} 0 0 ${sweep} 0 ${r} A ${r} ${r} 0 0 ${sweep} 0 ${-r} Z`;
    return [`${circle(outerRadius, 1)} ${circle(innerRadius, 0)}`];
  }
  const gap = Math.min(paddingAngle / 360, ...slices.map(slice => slice.pct / 200)) * TURN;
  let angle = 0;
  return slices.map(({ pct }) => {
    const start = angle + gap / 2;
    angle += pct / 100 * TURN;
    const end = angle - gap / 2;
    const large = end - start > Math.PI ? 1 : 0;
    return `M ${point(outerRadius, start)} A ${outerRadius} ${outerRadius} 0 ${large} 1 ${point(outerRadius, end)} L ${point(innerRadius, end)} A ${innerRadius} ${innerRadius} 0 ${large} 0 ${point(innerRadius, start)} Z`;
  });
}
