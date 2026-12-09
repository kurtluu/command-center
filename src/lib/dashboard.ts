import { analyzeWeek, makeCategorizer, sleepNights } from "./analysis.ts";
import { activeSource, calendarColor, getEvents } from "./calendar/index.ts";
import { FALLBACK_DEFAULT, colorName, makeBlockColor, resolveColor } from "./colors.ts";
import { loadConfig } from "./config.ts";
import { addDays, dayBoundaries, isoDate, localDateOf, mondayOf, parseIsoDate, shortDate, type LocalDate } from "./time.ts";
import type { AppConfig, Kind, SleepNight, TimelineBlock } from "./types.ts";
import { UNACCOUNTED, UNSORTED } from "./types.ts";

export type Status = { level: "good" | "warning" | "serious" | "critical"; label: string } | null;

export type Row = {
  id: string; name: string; color: string; target: number | null; kind: Kind;
  actual: number; planned: number; hist: number[]; status: Status; children?: Row[];
};

export type Dashboard = {
  source: "google" | "fixture";
  tz: string;
  fetchedAt: number;
  now: number;
  week: { start: string; label: string; isCurrent: boolean; dayLabels: string[]; elapsed: number; histLabels: string[] };
  rows: Row[];
  hero: { rowId: string; actual: number; target: number | null; prev: number };
  insight: string | null;
  timeline: (TimelineBlock & { color: string })[];
  categoryNames: Record<string, string>;
  legend: { color: string; label: string }[];
  defaultColor: string;
  sleep: { nights: SleepNight[]; plannedBed: number; targetHours: number };
  nextUp: { title: string; start: number; end: number; color: string; cat: string }[];
  review: { distractions: [string, number][]; friends: [string, number][]; unaccounted: number; unsorted: string[]; sheetColumn: string };
};

const HIST_WEEKS = 10;
const r1 = (x: number) => Math.round(x * 10) / 10;

export function status(kind: Kind, target: number | null, actual: number, elapsed: number): Status {
  if (kind === "none" || target === null) return null;
  if (kind === "goal") {
    const expected = target * elapsed;
    if (actual >= target) return { level: "good", label: "On target" };
    if (elapsed < 1) return actual >= expected * 0.9 ? { level: "good", label: "On pace" } : actual >= expected * 0.6 ? { level: "warning", label: "Behind pace" } : { level: "serious", label: "Behind" };
    return actual >= target * 0.7 ? { level: "warning", label: "Close" } : { level: "serious", label: "Behind" };
  }
  if (target === 0) return actual <= 2 ? { level: "good", label: "Within" } : actual <= 10 ? { level: "warning", label: "Over" } : { level: "critical", label: "Way over" };
  const ratio = actual / target;
  return ratio <= 1 ? { level: "good", label: "Within limit" } : ratio <= 1.3 ? { level: "warning", label: "Over" } : { level: "critical", label: "Way over" };
}

function weekLabel(start: LocalDate): string {
  const end = addDays(start, 6);
  const mon = (d: LocalDate) => new Date(Date.UTC(d.y, d.m - 1, d.d)).toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  return `${mon(start)} ${start.d} – ${start.m === end.m ? "" : mon(end) + " "}${end.d}`;
}

export async function buildDashboard(weekParam: string | null, now = Date.now()): Promise<Dashboard> {
  const config: AppConfig = loadConfig();
  const tz = config.timezone;
  const currentMonday = mondayOf(localDateOf(now, tz));
  const monday = (weekParam && parseIsoDate(weekParam)) ? mondayOf(parseIsoDate(weekParam)!) : currentMonday;
  const isCurrent = isoDate(monday) === isoDate(currentMonday);

  const histStart = addDays(monday, -7 * (HIST_WEEKS - 1));
  const rangeStart = dayBoundaries(addDays(histStart, -1), 1, tz)[0];
  const weekBounds = dayBoundaries(monday, 7, tz);
  const rangeEnd = weekBounds[7] + 2 * 86_400_000;
  const [{ events, fetchedAt }, calColor] = await Promise.all([getEvents(rangeStart, rangeEnd), calendarColor()]);
  const defaultColor = config.calendarDefaultColor || calColor || FALLBACK_DEFAULT;
  const categorize = makeCategorizer(config);

  // history: one analysis per week, oldest first; the last one is the selected week
  const weeks = Array.from({ length: HIST_WEEKS }, (_, i) => {
    const start = addDays(histStart, i * 7);
    return { start, a: analyzeWeek(events, dayBoundaries(start, 7, tz), categorize, config, now) };
  });
  const cur = weeks[HIST_WEEKS - 1].a;
  const elapsed = Math.max(0, Math.min(1, (now - weekBounds[0]) / (weekBounds[7] - weekBounds[0])));

  const catRow = (id: string, name: string, color: string, target: number | null, kind: Kind): Row => {
    const hist = weeks.map(w => r1(w.a.hours[id] || 0));
    const actual = cur.hours[id] || 0;
    return { id, name, color, target, kind, actual: r1(actual), planned: r1(cur.planned[id] || 0), hist, status: status(kind, target, actual, elapsed) };
  };

  const rows: Row[] = [];
  const seenGroups = new Set<string>();
  for (const c of config.categories) {
    if (c.hidden) continue;
    if (c.group) {
      if (seenGroups.has(c.group)) continue;
      seenGroups.add(c.group);
      const g = config.groups.find(x => x.id === c.group)!;
      const color = resolveColor(g.color, defaultColor);
      const members = config.categories.filter(x => x.group === g.id && !x.hidden);
      const children = members
        .map(x => catRow(x.id, x.name, x.color ? resolveColor(x.color, defaultColor) : color, x.target, x.kind))
        .filter((row, i) => !(members[i].hideWhenZero && row.actual === 0 && row.hist.every(h => h === 0)));
      const sum = (f: (r: Row) => number) => r1(children.reduce((s, ch) => s + f(ch), 0));
      const actual = sum(ch => ch.actual);
      rows.push({
        id: g.id, name: g.name, color, target: g.target, kind: g.kind, actual, planned: sum(ch => ch.planned),
        hist: weeks.map((_, i) => r1(children.reduce((s, ch) => s + ch.hist[i], 0))),
        status: status(g.kind, g.target, actual, elapsed), children,
      });
      continue;
    }
    const row = catRow(c.id, c.name, resolveColor(c.color, defaultColor), c.target, c.kind);
    if (c.hideWhenZero && row.actual === 0 && row.planned === 0 && row.hist.every(h => h === 0)) continue;
    rows.push(row);
  }
  if ((cur.hours[UNSORTED] || 0) > 0) rows.push(catRow(UNSORTED, "Unsorted", "#9e9e9e", null, "none"));
  rows.push(catRow(UNACCOUNTED, "Unaccounted", "#6b6b6b", 0, "limit"));

  // hero = first group (Job)
  const heroRow = rows.find(r => r.children) || rows[0];
  const hero = { rowId: heroRow.id, actual: heroRow.actual, target: heroRow.target, prev: heroRow.hist[HIST_WEEKS - 2] };

  // insight: inside the hero group, what's carrying it and what's missing
  let insight: string | null = null;
  if (heroRow.children) {
    const untargeted = heroRow.children.filter(c => c.target === null).sort((a, b) => b.actual - a.actual)[0];
    const gaps = heroRow.children.filter(c => c.target && c.actual < c.target * Math.max(elapsed, 0.01) * 0.7)
      .sort((a, b) => (b.target! - b.actual) - (a.target! - a.actual)).slice(0, 2);
    const parts: string[] = [];
    if (untargeted && heroRow.actual > 0 && untargeted.actual / heroRow.actual >= 0.3)
      parts.push(`<b>${untargeted.actual.toFixed(1)}h of ${heroRow.name} is ${untargeted.name.toLowerCase()}</b>, which has no target`);
    if (gaps.length) parts.push(`the gaps are ${gaps.map(g => `<b>${g.name} (${g.actual.toFixed(1)} of ${g.target}h)</b>`).join(" and ")}`);
    if (parts.length) insight = parts.map(p => p.replace(/^./, ch => ch.toUpperCase())).join(". ") + ".";
  }

  const blockColor = makeBlockColor(config, defaultColor);
  const timeline = cur.timeline.map(b => ({ ...b, color: blockColor(b.colorId, b.cat).hex }));

  // legend: each color present this week, named by the category it is used for most
  const usage = new Map<string, Map<string, number>>();
  for (const b of cur.timeline) {
    const k = blockColor(b.colorId, b.cat).key;
    const m = usage.get(k) || new Map<string, number>();
    m.set(b.cat, (m.get(b.cat) || 0) + (b.e - b.s));
    usage.set(k, m);
  }
  const catName = (id: string) => config.categories.find(c => c.id === id)?.name
    || config.groups.find(g => g.id === config.categories.find(c => c.id === id)?.group)?.name || id;
  const categoryNames: Record<string, string> = Object.fromEntries(config.categories.map(c => [c.id, c.group ? `${catName(c.id)} (${config.groups.find(g => g.id === c.group)?.name})` : c.name]));
  categoryNames[UNSORTED] = "Unsorted";
  const legend = [...usage.entries()]
    .map(([k, m]) => {
      const top = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([c]) => {
        const cfg = config.categories.find(x => x.id === c);
        return (cfg?.group ? config.groups.find(g => g.id === cfg.group)?.name : cfg?.name) || c;
      });
      const total = [...m.values()].reduce((a, b) => a + b, 0);
      const name = k === "default" ? "Calendar default" : colorName(k) || k;
      return { color: resolveColor(k, defaultColor), label: `${name} · ${[...new Set(top)].join(", ").toLowerCase()}`, total };
    })
    .sort((a, b) => b.total - a.total)
    .map(({ color, label }) => ({ color, label }));

  // sleep: nights up to the end of the selected week
  const nights = sleepNights(events, config).filter(n => n.date <= isoDate(addDays(monday, 6))).slice(-42);
  const [ph, pm] = config.sleep.plannedBedtime.split(":").map(Number);
  const plannedBed = ph * 60 + pm > 12 * 60 ? ph * 60 + pm - 1440 : ph * 60 + pm;

  // next up: upcoming events in the next 36h
  const sleepRx = new RegExp(config.sleep.titlePattern, "i");
  const nextUp = events
    .filter(e => e.start >= now - 5 * 60_000 && e.start < now + 36 * 3_600_000 && !sleepRx.test(e.title))
    .sort((a, b) => a.start - b.start).slice(0, 5)
    .map(e => ({ title: e.title, start: e.start, end: e.end, color: blockColor(e.colorId, categorize(e.title)).hex, cat: catName(categorize(e.title)) }));

  const end = addDays(monday, 6);
  return {
    source: activeSource(), tz, fetchedAt, now,
    week: {
      start: isoDate(monday), label: weekLabel(monday), isCurrent,
      dayLabels: Array.from({ length: 7 }, (_, i) => shortDate(addDays(monday, i))),
      elapsed, histLabels: weeks.map(w => shortDate(w.start)),
    },
    rows, hero, insight, timeline, categoryNames, legend, defaultColor,
    sleep: { nights, plannedBed, targetHours: config.sleep.targetHours },
    nextUp,
    review: {
      distractions: cur.distractions, friends: cur.friends, unaccounted: r1(cur.hours[UNACCOUNTED] || 0),
      unsorted: cur.unsortedTitles, sheetColumn: `${shortDate(monday)} - ${shortDate(end)}`,
    },
  };
}
