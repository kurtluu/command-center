import { analyzeWeek, makeCategorizer, sleepNights } from "./analysis.ts";
import { activeSource, calendarColor, getEvents } from "./calendar/index.ts";
import { FALLBACK_DEFAULT, makeBlockColor, resolveColor } from "./colors.ts";
import { loadConfig } from "./config.ts";
import type { Status } from "./dashboard.ts";
import { addDays, dayBoundaries, isoDate, localDateOf, mondayOf, parseIsoDate, weekdayMon0, zonedToUtc } from "./time.ts";
import type { AppConfig, CategoryConfig, Kind, SleepNight } from "./types.ts";
import { UNACCOUNTED, UNSORTED } from "./types.ts";

// The day page: where today's hours went, what today needs to keep the week on pace, and how it compares with
// a usual day. Built from the same minute-level analysis as the week page, run over a single day.

export type DayRow = {
  id: string; name: string; color: string; kind: Kind; weekTarget: number | null;
  actual: number;          // logged today (up to now)
  planned: number;         // still on today's calendar
  need: number | null;     // goal: hours today needs to stay on pace · limit: today's share of what's left
  usual: number | null;    // same weekday, average of the last 4 weeks (up to this time of day, when viewing today)
  status: Status;
  children?: DayRow[];
};

export type DayBlock = { s: number; e: number; title: string; cat: string; color: string; planned: boolean };
export type DayGap = { s: number; e: number };

export type DayData = {
  source: "google" | "fixture";
  tz: string;
  fetchedAt: number;
  now: number;
  day: {
    date: string; label: string; weekdayName: string; weekStart: string;
    isToday: boolean; isFuture: boolean; daysLeft: number; minutes: number; nowMin: number | null;
  };
  rows: DayRow[];
  heroId: string;
  blocks: DayBlock[];
  gaps: DayGap[];            // unlogged stretches of 15+ min before now
  categoryNames: Record<string, string>;
  summary: { elapsed: number; logged: number; unlogged: number; distraction: number; doomscroll: number };
  lastNight: SleepNight | null;
  sleep: { plannedBed: number; targetHours: number };
  restOfDay: { title: string; start: number; end: number; color: string; cat: string }[];
};

const MIN = 60_000;
const USUAL_WEEKS = 4;
const GAP_MIN = 15;
const r1 = (x: number) => Math.round(x * 10) / 10;
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function dayStatus(kind: Kind, weekTarget: number | null, need: number | null, actual: number, planned: number,
  phase: "past" | "today" | "future"): Status {
  if (kind === "none" || weekTarget === null || need === null) return null;
  if (kind === "goal") {
    if (need <= 0.05) return { level: "good", label: "Week met" };
    if (actual >= need) return { level: "good", label: "Met" };
    const short = need - actual - (phase === "past" ? 0 : planned);
    if (phase !== "past" && short <= need * 0.1) return { level: "good", label: phase === "today" ? "On track" : "Planned" };
    if (phase === "past" && actual >= need * 0.7) return { level: "warning", label: "Close" };
    return { level: phase === "past" ? "serious" : "warning", label: `Short ${r1(short).toFixed(1)}h` };
  }
  if (weekTarget === 0) return actual <= 0.5 ? { level: "good", label: "Within" } : actual <= 2 ? { level: "warning", label: "Over" } : { level: "critical", label: "Way over" };
  if (need <= 0) return { level: "warning", label: "Week limit used" };
  const ratio = actual / need;
  return ratio <= 1 ? { level: "good", label: "Within" } : ratio <= 1.3 ? { level: "warning", label: "Over" } : { level: "critical", label: "Way over" };
}

export async function buildDay(dateParam: string | null, now = Date.now()): Promise<DayData> {
  const config: AppConfig = loadConfig();
  const tz = config.timezone;
  const today = localDateOf(now, tz);
  const date = (dateParam && parseIsoDate(dateParam)) || today;
  const [dayStart, dayEnd] = dayBoundaries(date, 1, tz);
  const isToday = isoDate(date) === isoDate(today);
  const isFuture = dayStart > now;
  const phase = isToday ? "today" : isFuture ? "future" : "past";
  const k = weekdayMon0(date);
  const monday = mondayOf(date);
  const monStart = zonedToUtc(monday, tz);

  const rangeStart = Math.min(monStart, zonedToUtc(addDays(date, -7 * USUAL_WEEKS - 1), tz));
  const [{ events, fetchedAt }, calColor] = await Promise.all([getEvents(rangeStart, dayEnd), calendarColor()]);
  const defaultColor = config.calendarDefaultColor || calColor || FALLBACK_DEFAULT;
  const categorize = makeCategorizer(config);
  const blockColor = makeBlockColor(config, defaultColor);

  const day = analyzeWeek(events, [dayStart, dayEnd], categorize, config, now);
  const before = k > 0 ? analyzeWeek(events, [monStart, dayStart], categorize, config, now).hours : {};

  // usual: the same weekday in each of the last 4 weeks. When viewing today, only up to the same time of day.
  const usualSum: Record<string, number> = {};
  let usualN = 0;
  for (let w = 1; w <= USUAL_WEEKS; w++) {
    const b = dayBoundaries(addDays(date, -7 * w), 1, tz);
    if (b[0] < rangeStart) continue;
    const asOf = isToday ? b[0] + (now - dayStart) : Infinity;
    const h = analyzeWeek(events, b, categorize, config, asOf).hours;
    if (!Object.keys(h).some(c => c !== UNACCOUNTED)) continue; // nothing logged that day (before your calendar history)
    for (const [c, v] of Object.entries(h)) usualSum[c] = (usualSum[c] || 0) + v;
    usualN++;
  }

  const daysLeft = 7 - k;
  const mk = (id: string, name: string, color: string, kind: Kind, weekTarget: number | null, ids: string[]): DayRow => {
    const sum = (o: Record<string, number>) => ids.reduce((s, c) => s + (o[c] || 0), 0);
    const actual = sum(day.hours), planned = sum(day.planned);
    const need = weekTarget === null || kind === "none" ? null : Math.max(0, (weekTarget - sum(before)) / daysLeft);
    return {
      id, name, color, kind, weekTarget,
      actual: r1(actual), planned: r1(planned), need: need === null ? null : r1(need),
      usual: usualN ? r1(sum(usualSum) / usualN) : null,
      status: dayStatus(kind, weekTarget, need, actual, planned, phase),
    };
  };

  const rows: DayRow[] = [];
  const seen = new Set<string>();
  const visible = (c: CategoryConfig) => !c.hidden;
  for (const c of config.categories.filter(visible)) {
    if (c.group) {
      if (seen.has(c.group)) continue;
      seen.add(c.group);
      const g = config.groups.find(x => x.id === c.group)!;
      const color = resolveColor(g.color, defaultColor);
      const members = config.categories.filter(x => x.group === g.id && visible(x));
      const row = mk(g.id, g.name, color, g.kind, g.target, members.map(m => m.id));
      row.children = members
        .map(m => mk(m.id, m.name, m.color ? resolveColor(m.color, defaultColor) : color, m.kind, m.target, [m.id]))
        .filter(ch => ch.actual > 0 || ch.planned > 0 || ch.need !== null);
      rows.push(row);
      continue;
    }
    rows.push(mk(c.id, c.name, resolveColor(c.color, defaultColor), c.kind, c.target, [c.id]));
  }
  if ((day.hours[UNSORTED] || 0) + (day.planned[UNSORTED] || 0) > 0) rows.push(mk(UNSORTED, "Unsorted", "#9e9e9e", "none", null, [UNSORTED]));
  rows.push(mk(UNACCOUNTED, "Unaccounted", "#6b6b6b", "limit", 0, [UNACCOUNTED]));

  // timeline blocks, split at "now" into logged and planned; gaps = unlogged stretches before now
  const minutes = Math.round((dayEnd - dayStart) / MIN);
  const cut = Math.max(0, Math.min(minutes, Math.floor((now - dayStart) / MIN)));
  const blocks: DayBlock[] = [];
  for (const b of day.timeline) {
    const color = blockColor(b.colorId, b.cat).hex;
    const part = (s: number, e: number, planned: boolean) => blocks.push({ s, e, title: b.title, cat: b.cat, color, planned });
    if (b.s < cut && b.e > cut) { part(b.s, cut, false); part(cut, b.e, true); } else part(b.s, b.e, b.s >= cut);
  }
  const gaps: DayGap[] = [];
  let at = 0;
  for (const b of [...blocks.filter(x => !x.planned), { s: cut, e: cut }]) {
    const end = Math.min(b.s, cut);
    if (end - at >= GAP_MIN) gaps.push({ s: at, e: end });
    at = Math.max(at, b.e);
  }

  const catName = (id: string) => config.categories.find(c => c.id === id)?.name || (id === UNSORTED ? "Unsorted" : id);
  const categoryNames: Record<string, string> = Object.fromEntries(config.categories.map(c => {
    const g = c.group ? config.groups.find(x => x.id === c.group) : null;
    return [c.id, g ? `${c.name} (${g.name})` : c.name];
  }));
  categoryNames[UNSORTED] = "Unsorted";

  const distractionIds = config.categories.filter(c => c.distraction).map(c => c.id);
  const elapsed = cut / 60;
  const unlogged = day.hours[UNACCOUNTED] || 0;
  const heroGroup = config.groups[0]?.id;

  const nights = sleepNights(events, config);
  const lastNight = nights.find(n => n.date === isoDate(date)) || null;
  const [ph, pm] = config.sleep.plannedBedtime.split(":").map(Number);
  const plannedBed = ph * 60 + pm > 12 * 60 ? ph * 60 + pm - 1440 : ph * 60 + pm;

  const sleepRx = new RegExp(config.sleep.titlePattern, "i");
  const restOfDay = !isToday ? [] : events
    .filter(e => e.start >= now - 5 * MIN && e.start < dayEnd && !sleepRx.test(e.title))
    .sort((a, b) => a.start - b.start).slice(0, 6)
    .map(e => ({ title: e.title, start: e.start, end: e.end, color: blockColor(e.colorId, categorize(e.title)).hex, cat: catName(categorize(e.title)) }));

  return {
    source: activeSource(), tz, fetchedAt, now,
    day: {
      date: isoDate(date),
      label: new Date(Date.UTC(date.y, date.m - 1, date.d)).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" }),
      weekdayName: WEEKDAYS[k], weekStart: isoDate(monday),
      isToday, isFuture, daysLeft, minutes, nowMin: isToday ? cut : null,
    },
    rows, heroId: rows.find(r => r.id === heroGroup) ? heroGroup! : rows[0].id,
    blocks, gaps, categoryNames,
    summary: {
      elapsed: r1(elapsed), logged: r1(elapsed - unlogged), unlogged: r1(unlogged),
      distraction: r1(distractionIds.reduce((s, c) => s + (day.hours[c] || 0), 0)),
      doomscroll: r1(day.hours["doomscroll"] || 0),
    },
    lastNight,
    sleep: { plannedBed, targetHours: config.sleep.targetHours },
    restOfDay,
  };
}
