import { clock, fmt, hm, timeOf } from "../components/format.ts";
import { buildDashboard, type Row } from "./dashboard.ts";
import { buildDay, type DayRow } from "./day.ts";

// Plain-text summary of the dashboard's numbers, for agents (Hermes) to read instead of re-deriving them from raw
// calendar events. Same categorization, overlap rule, targets and pace math as the pages, in a few hundred tokens.

const target = (r: { target: number | null; kind: string }) =>
  r.target === null ? "no target" : r.kind === "limit" ? (r.target === 0 ? "aim 0" : `limit ${fmt(r.target)}h`) : `target ${fmt(r.target)}h`;

function weekLine(r: Row, indent = ""): string {
  const parts = [`${indent}${r.name}: ${fmt(r.actual)}h (${target(r)})`];
  if (r.planned > 0) parts.push(`${fmt(r.planned)}h still planned`);
  if (r.status) parts.push(r.status.label);
  parts.push(`last week ${fmt(r.hist[r.hist.length - 2])}h`);
  return parts.join(" · ");
}

function dayLine(r: DayRow, isFuture: boolean, usualLabel: string, indent = ""): string {
  const shown = isFuture ? r.planned : r.actual;
  const parts = [`${indent}${r.name}: ${fmt(shown)}h${isFuture ? " planned" : ""}`];
  if (!isFuture && r.planned > 0) parts.push(`${fmt(r.planned)}h still planned`);
  const done = r.need !== null && r.weekTarget !== null && r.weekTarget > 0 && r.need <= 0.05;
  if (r.need !== null && r.weekTarget) parts.push(done ? (r.kind === "goal" ? "week target met" : "week limit used") : `${r.kind === "goal" ? "needs" : "share"} ${fmt(r.need)}h today`);
  if (r.status && !done) parts.push(r.status.label);
  if (r.usual !== null) parts.push(`${usualLabel} ${fmt(r.usual)}h`);
  return parts.join(" · ");
}

export async function weekSummary(week: string | null, now = Date.now()): Promise<string> {
  const d = await buildDashboard(week, now);
  const out: string[] = [];
  out.push(`WEEK ${d.week.label} (Mon–Sun, ${d.tz})${d.week.isCurrent ? ` · this week, ${Math.round(d.week.elapsed * 100)}% elapsed` : ""} · data: ${d.source === "google" ? "live calendar" : "saved sample"}`);
  out.push("Hours by category (logged so far; overlaps counted once, shortest event wins; Unaccounted = calendar gaps):");
  for (const r of d.rows) {
    out.push(weekLine(r, "- "));
    for (const c of r.children || []) out.push(weekLine(c, "  - "));
  }
  if (d.insight) out.push(`Insight: ${d.insight.replace(/<[^>]+>/g, "")}`);
  const n = d.sleep.nights, wk = n.filter(x => x.date >= d.week.start), last7 = n.slice(-7);
  if (wk.length) out.push(`Sleep this week: ${fmt(wk.reduce((a, x) => a + x.hours, 0) / wk.length)}h/night over ${wk.length} nights (target ${d.sleep.targetHours}h)`);
  if (last7.length) out.push(`Bedtime, 7-night average: ${clock(last7.reduce((a, x) => a + x.bed, 0) / last7.length)} (plan ${clock(d.sleep.plannedBed)})`);
  if (d.review.distractions.length) out.push(`Top distractions: ${d.review.distractions.map(([t, h]) => `${t} ${fmt(h)}h`).join(", ")}`);
  if (d.review.friends.length) out.push(`Top friends (time spent): ${d.review.friends.map(([t, h]) => `${t} ${fmt(h)}h`).join(", ")}`);
  if (d.review.unsorted.length) out.push(`Unsorted event titles (no rule matched): ${d.review.unsorted.slice(0, 8).join(", ")}`);
  return out.join("\n");
}

export async function daySummary(date: string | null, now = Date.now()): Promise<string> {
  const d = await buildDay(date, now);
  const day = d.day, s = d.summary;
  const usualLabel = `usual ${day.weekdayName}${day.isToday ? " by now" : ""}`;
  const out: string[] = [];
  out.push(`DAY ${day.weekdayName}, ${day.label} (${day.date}, ${d.tz})${day.isToday ? ` · today, as of ${timeOf(d.now, d.tz)}` : day.isFuture ? " · future (planned only)" : ""} · data: ${d.source === "google" ? "live calendar" : "saved sample"}`);
  if (!day.isFuture) out.push(`Logged ${fmt(s.logged)}h of ${fmt(s.elapsed)}h elapsed · unlogged ${fmt(s.unlogged)}h · distractions ${fmt(s.distraction)}h (doomscroll ${fmt(s.doomscroll)}h)`);
  if (d.lastNight) out.push(`Last night: ${fmt(d.lastNight.hours)}h, ${clock(d.lastNight.bed)} → ${clock(d.lastNight.wake)} (planned bedtime ${clock(d.sleep.plannedBed)})`);
  out.push(`By category ("needs" = (weekly target − done before today) ÷ ${day.daysLeft} day${day.daysLeft === 1 ? "" : "s"} left; "share" = the same for limits; "${usualLabel}" = average of the last 4 ${day.weekdayName}s):`);
  for (const r of d.rows) {
    out.push(dayLine(r, day.isFuture, usualLabel, "- "));
    for (const c of r.children || []) out.push(dayLine(c, day.isFuture, usualLabel, "  - "));
  }
  if (d.gaps.length) out.push(`Unlogged gaps (15+ min): ${d.gaps.map(g => `${clock(g.s)}–${clock(g.e)} (${hm((g.e - g.s) / 60)})`).join(", ")}`);
  const merged: { s: number; e: number; title: string; cat: string; planned: boolean }[] = [];
  for (const b of d.blocks) {
    const p = merged[merged.length - 1];
    if (p && p.e === b.s && p.title === b.title) p.e = b.e; else merged.push({ ...b });
  }
  if (merged.length) out.push("Timeline:\n" + merged.map(b => `- ${clock(b.s)}–${clock(b.e)} ${b.title} [${d.categoryNames[b.cat] || b.cat}]${b.planned ? " (planned)" : ""}`).join("\n"));
  return out.join("\n");
}
