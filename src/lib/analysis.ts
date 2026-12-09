import type { AppConfig, CalEvent, SleepNight, TimelineBlock, WeekAnalysis } from "./types.ts";
import { UNACCOUNTED, UNSORTED } from "./types.ts";
import { localDateOf, localParts, isoDate, zonedToUtc } from "./time.ts";

// ---------- categorizer ----------

export type Categorizer = (title: string) => string;

export function makeCategorizer(config: AppConfig): Categorizer {
  const compiled = config.rules.map(([cat, rx]) => [cat, new RegExp(rx, "i")] as const);
  return (title: string) => {
    const t = title.trim();
    for (const [cat, rx] of compiled) if (rx.test(t)) return cat;
    return UNSORTED;
  };
}

// ---------- week analysis ----------

const MIN = 60_000;

/**
 * Splits [start, end) into minutes and gives each minute to one event: the shortest event overlapping it
 * (the most specific one). This is the "overlaps counted once" rule from the Calendar Analysis tab.
 * Minutes after `asOf` count as planned, not actual.
 */
export function analyzeWeek(
  events: CalEvent[], dayStarts: number[], categorize: Categorizer, config: AppConfig, asOf: number,
): WeekAnalysis & { planned: Record<string, number> } {
  const start = dayStarts[0], end = dayStarts[dayStarts.length - 1];
  const n = Math.round((end - start) / MIN);
  const owner = new Int32Array(n).fill(-1);
  const ownerDur = new Float64Array(n).fill(Infinity);
  const inWeek = events.filter(e => e.end > start && e.start < end && e.end > e.start);
  const cats = inWeek.map(e => categorize(e.title));

  inWeek.forEach((e, idx) => {
    const dur = e.end - e.start;
    const a = Math.max(0, Math.floor((e.start - start) / MIN));
    const b = Math.min(n, Math.ceil((e.end - start) / MIN));
    for (let i = a; i < b; i++) {
      if (dur < ownerDur[i]) { owner[i] = idx; ownerDur[i] = dur; }
    }
  });

  const asOfIdx = Math.max(0, Math.min(n, Math.floor((asOf - start) / MIN)));
  const hours: Record<string, number> = {};
  const planned: Record<string, number> = {};
  const daily: Record<string, number>[] = Array.from({ length: dayStarts.length - 1 }, () => ({}));
  const dayIdx = dayStarts.map(t => Math.round((t - start) / MIN));
  let day = 0;
  for (let i = 0; i < n; i++) {
    while (day < daily.length - 1 && i >= dayIdx[day + 1]) day++;
    const cat = owner[i] >= 0 ? cats[owner[i]] : UNACCOUNTED;
    if (i < asOfIdx) {
      hours[cat] = (hours[cat] || 0) + 1 / 60;
      daily[day][cat] = (daily[day][cat] || 0) + 1 / 60;
    } else if (cat !== UNACCOUNTED) {
      planned[cat] = (planned[cat] || 0) + 1 / 60;
    }
  }

  // timeline: merge runs of the same owner, split at local midnights
  const timeline: TimelineBlock[] = [];
  let i = 0;
  while (i < n) {
    if (owner[i] < 0) { i++; continue; }
    let j = i + 1;
    const d = dayIdx.findIndex((t, k) => k < dayIdx.length - 1 && i >= t && i < dayIdx[k + 1]);
    while (j < n && owner[j] === owner[i] && j < dayIdx[d + 1]) j++;
    const e = inWeek[owner[i]];
    timeline.push({ day: d, s: i - dayIdx[d], e: j - dayIdx[d], title: e.title, cat: cats[owner[i]], colorId: e.colorId });
    i = j;
  }

  // distractions + friends from actual (past) blocks
  const distractionCats = new Set(config.categories.filter(c => c.distraction).map(c => c.id));
  const stop = new Set(config.friendStopwords);
  const distractions = new Map<string, { h: number; label: string }>();
  const friends = new Map<string, number>();
  for (const b of timeline) {
    const blockStart = start + (dayIdx[b.day] + b.s) * MIN;
    if (blockStart >= asOf) continue;
    const h = (Math.min(b.e, asOfIdx - dayIdx[b.day]) - b.s) / 60;
    if (h <= 0) continue;
    if (distractionCats.has(b.cat)) {
      const label = b.title.trim();
      const key = label.toLowerCase();
      const cur = distractions.get(key);
      distractions.set(key, { h: (cur?.h || 0) + h, label: cur?.label || label });
    }
    for (const m of b.title.matchAll(/\b(?:w|with)\s+([A-Z][a-z]+)(?:\/([A-Z][a-z]+))?/g)) {
      for (const name of [m[1], m[2]]) if (name && !stop.has(name)) friends.set(name, (friends.get(name) || 0) + h);
    }
  }

  const round = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v * 100) / 100]));
  return {
    start, end,
    hours: round(hours), planned: round(planned), daily: daily.map(round), timeline,
    distractions: [...distractions.values()].sort((a, b) => b.h - a.h).slice(0, 3).map(d => [d.label, Math.round(d.h * 10) / 10]),
    friends: [...friends.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => [k, Math.round(v * 10) / 10]),
    unsortedTitles: [...new Set(inWeek.filter((_, k) => cats[k] === UNSORTED).map(e => e.title))],
    loggedThrough: Math.min(asOf, end),
  };
}

// ---------- sleep ----------

export function sleepNights(events: CalEvent[], config: AppConfig): SleepNight[] {
  const rx = new RegExp(config.sleep.titlePattern, "i");
  const tz = config.timezone;
  const byDate = new Map<string, SleepNight>();
  for (const e of events) {
    if (!rx.test(e.title.trim()) || e.end <= e.start) continue;
    const wakeDate = localDateOf(e.end, tz);
    const midnight = zonedToUtc(wakeDate, tz);
    const night: SleepNight = {
      date: isoDate(wakeDate),
      bed: Math.round((e.start - midnight) / MIN),
      wake: Math.round((e.end - midnight) / MIN),
      hours: Math.round((e.end - e.start) / MIN / 6) / 10,
    };
    const prev = byDate.get(night.date);
    if (!prev || night.hours > prev.hours) byDate.set(night.date, night); // keep the main sleep, not a nap
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function minutesOfDay(ms: number, tz: string): number {
  const p = localParts(ms, tz);
  return p.h * 60 + p.mi;
}
