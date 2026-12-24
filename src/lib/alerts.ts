import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fmt, hm, timeOf, dayOf } from "../components/format.ts";
import { makeCategorizer } from "./analysis.ts";
import { getEvents } from "./calendar/index.ts";
import { loadConfig } from "./config.ts";
import { buildDashboard } from "./dashboard.ts";
import { buildDay, type DayRow } from "./day.ts";
import { maskHandle, sendIMessage } from "./imessage.ts";
import { hasNotion } from "./notion.ts";
import { replaceFile } from "./replace-file.ts";
import { buildStandupDigest, DEFAULT_STANDUP } from "./standup.ts";
import { addDays, isoDate, localDateOf, localParts, mondayOf, zonedToUtc } from "./time.ts";
import type { AlertsConfig, AppConfig } from "./types.ts";
import { UNSORTED } from "./types.ts";
import { loopFinished, loopStarted, registerLoop } from "./loop-status.ts";

// Drift alerts (DESIGN.md J3): Jarvis speaks up when the day drifts, by iMessage. Rare by design: one message
// per rule per day (per checkpoint for pace), a weekly budget for pace + limit messages, quiet hours, and mutes.
// Alerts only inform. They never touch the calendar.
//
// Rules, each checked every few minutes by the server (src/instrumentation.ts):
//   bedtime  30+ min past the planned bedtime and you're still logging something other than Sleep
//   pace     at checkpoints (Wed/Fri noon): goals well behind pace that the calendar doesn't already cover,
//            plus the next open windows to catch up in
//   limits   a category or group past its daily cap (e.g. 2h of gaming today)
//   standup  a morning digest of stalled board cards

export type Rule = "bedtime" | "pace" | "limit" | "standup";
export type Alert = { key: string; rule: Rule; id: string; text: string; budgeted: boolean };
export type LogEntry = { at: number; key: string; rule: Rule; text: string; status: "sent" | "dry-run" | "failed"; error?: string };
export type Decision = { alert: Alert; action: "send" | "hold" | "skip"; reason?: string };

const MIN = 60_000, HOUR = 3_600_000;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MAX_LOG = 300, MAX_FAILURES = 3;

const defaults = (a: AlertsConfig) => ({
  checkEveryMin: a.checkEveryMin ?? 5,
  weeklyBudget: a.weeklyBudget ?? 5,
  quietHours: a.quietHours ?? ["02:30", "10:00"] as [string, string],
  bedtime: a.bedtime === false ? null : { graceMin: a.bedtime?.graceMin ?? 30, windowHours: a.bedtime?.windowHours ?? 4 },
  pace: a.pace === false ? null : {
    checkpoints: a.pace?.checkpoints ?? ["Wed 12:00", "Fri 12:00"],
    behindPct: a.pace?.behindPct ?? 25, minBehindHours: a.pace?.minBehindHours ?? 1,
  },
  standup: a.standup === false ? null : {
    at: a.standup?.at ?? DEFAULT_STANDUP.at, windowHours: a.standup?.windowHours ?? DEFAULT_STANDUP.windowHours,
  },
  limits: a.limits ?? {},
  muted: a.muted ?? [],
  to: a.imessage?.to?.trim() ?? "",
});

const hhmm = (s: string) => { const [h, m] = s.split(":").map(Number); return { h, m, min: h * 60 + m }; };
const localMin = (ms: number, tz: string) => { const p = localParts(ms, tz); return (p.h % 24) * 60 + p.mi; };
const shortTime = (ms: number, tz: string) => timeOf(ms, tz).replace(":00", "");
const h1 = (x: number) => fmt(x).replace(/\.0$/, ""); // 2.0 → "2", 2.5 → "2.5"

// ---------- rules ----------

/** Still up 30+ min past the planned bedtime, logging something other than Sleep. */
async function bedtimeAlert(config: AppConfig, cfg: NonNullable<ReturnType<typeof defaults>["bedtime"]>, now: number): Promise<Alert | null> {
  const tz = config.timezone;
  const { h, m } = hhmm(config.sleep.plannedBedtime);
  const today = localDateOf(now, tz);
  const bed = [addDays(today, -1), today].map(d => zonedToUtc(d, tz, h, m)).filter(b => b <= now).pop();
  if (!bed || now < bed + cfg.graceMin * MIN || now > bed + cfg.windowHours * HOUR) return null;

  const sleepRx = new RegExp(config.sleep.titlePattern, "i");
  const categorize = makeCategorizer(config);
  const { events } = await getEvents(bed - 12 * HOUR, now + HOUR);
  // minute by minute since bedtime, shortest event wins (the dashboard's overlap rule); sleep events are skipped
  const span = Math.floor((now - bed) / MIN);
  const owner: (string | null)[] = new Array(span).fill(null);
  const awake = events.filter(e => !sleepRx.test(e.title) && e.start < now && e.end > bed).sort((a, b) => (b.end - b.start) - (a.end - a.start));
  let lastActive = 0;
  for (const e of awake) {
    lastActive = Math.max(lastActive, Math.min(e.end, now));
    for (let i = Math.max(0, Math.floor((e.start - bed) / MIN)); i < Math.min(span, Math.ceil((e.end - bed) / MIN)); i++) owner[i] = categorize(e.title);
  }
  const mins = new Map<string, number>();
  for (const c of owner) if (c) mins.set(c, (mins.get(c) || 0) + 1);
  const total = [...mins.values()].reduce((a, b) => a + b, 0);
  // Something logged in the last 30 min, and 15+ min of it since bedtime: you're up. Nothing logged lately: you
  // probably went to bed and the Sleep event will arrive after you wake.
  if (total < 15 || lastActive < now - 30 * MIN) return null;

  const name = (id: string) => config.categories.find(c => c.id === id)?.name ?? (id === UNSORTED ? "Unsorted" : id);
  const top = [...mins.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([c, n]) => `${name(c)} ${hm(n / 60)}`);
  const night = isoDate(localDateOf(bed - 12 * HOUR, tz)); // the evening this night belongs to
  const wake = now + config.sleep.targetHours * HOUR;
  return {
    key: `bedtime:${night}`, rule: "bedtime", id: "bedtime", budgeted: false,
    text: `It's ${shortTime(now, tz)}. Bed was planned for ${shortTime(bed, tz)}. Since then: ${top.join(", ")}. Going now still gets you ${config.sleep.targetHours}h by ${shortTime(wake, tz)}.`,
  };
}

/** Free stretches of 90+ min in the next 36h, inside waking hours (end of quiet hours → planned bedtime). */
async function openWindows(config: AppConfig, quiet: [string, string], now: number): Promise<{ s: number; e: number }[]> {
  const tz = config.timezone;
  const until = now + 36 * HOUR;
  const { events } = await getEvents(now - 12 * HOUR, until);
  const dayStart = hhmm(quiet[1]), bed = hhmm(config.sleep.plannedBedtime);
  const windows: { s: number; e: number }[] = [];
  for (let i = 0; i <= 2; i++) {
    const d = addDays(localDateOf(now, tz), i);
    const s = Math.max(now, zonedToUtc(d, tz, dayStart.h, dayStart.m));
    // a bedtime before noon (00:45) belongs to the next calendar day
    const e = Math.min(until, zonedToUtc(bed.min < 12 * 60 ? addDays(d, 1) : d, tz, bed.h, bed.m));
    if (e <= s) continue;
    let at = s;
    for (const ev of events.filter(x => x.end > s && x.start < e).sort((a, b) => a.start - b.start)) {
      if (ev.start - at >= 90 * MIN) windows.push({ s: at, e: ev.start });
      at = Math.max(at, ev.end);
    }
    if (e - at >= 90 * MIN) windows.push({ s: at, e });
  }
  return windows;
}

/** At a checkpoint: goals behind pace by 25%+ (and 1h+) that the rest of the week's calendar doesn't cover. */
async function paceAlert(config: AppConfig, cfg: NonNullable<ReturnType<typeof defaults>["pace"]>, quiet: [string, string], now: number): Promise<Alert | null> {
  const tz = config.timezone;
  const monday = mondayOf(localDateOf(now, tz));
  const active = cfg.checkpoints.map(label => {
    const [day, time] = label.trim().split(/\s+/);
    const wd = WEEKDAYS.findIndex(w => w.toLowerCase() === day.slice(0, 3).toLowerCase());
    const { h, m } = hhmm(time ?? "12:00");
    return { label, wd, at: wd < 0 ? NaN : zonedToUtc(addDays(monday, wd), tz, h, m) };
  }).filter(c => c.at <= now && now < c.at + 3 * HOUR).pop(); // a 3h window, so a restart doesn't skip it
  if (!active) return null;

  const d = await buildDashboard(null, now);
  const behind = d.rows
    .filter(r => r.kind === "goal" && r.target && r.target > 0)
    .map(r => ({ r, pace: r.target! * d.week.elapsed, gap: r.target! * d.week.elapsed - r.actual }))
    .filter(x => x.gap >= Math.max(cfg.minBehindHours, x.pace * cfg.behindPct / 100) && x.r.actual + x.r.planned < x.r.target!)
    .sort((a, b) => b.gap - a.gap).slice(0, 3);
  if (!behind.length) return null;

  const [first, ...rest] = behind;
  const parts = [`${DAY_NAMES[active.wd]} check-in: ${first.r.name} is ${h1(first.gap)}h behind pace (${h1(first.r.actual)} of ${h1(first.r.target!)}h).`];
  if (rest.length) parts.push(`${rest.map(x => `${x.r.name} ${h1(x.gap)}h`).join(", ")} behind too.`);
  const open = (await openWindows(config, quiet, now)).slice(0, 2);
  if (open.length) parts.push(`Open: ${open.map(w => `${dayOf(w.s, now, tz)} ${shortTime(w.s, tz)}–${shortTime(w.e, tz)}`).join(", ")}.`);
  return { key: `pace:${isoDate(monday)}:${active.label}`, rule: "pace", id: "pace", budgeted: true, text: parts.join(" ") };
}

/** Categories or groups at their daily cap today, while you're still at it (logged in the last 30 min). A cap
 *  crossed at 2 PM and left alone isn't worth a message at 6. */
async function limitAlerts(config: AppConfig, limits: Record<string, number>, now: number): Promise<Alert[]> {
  const ids = Object.keys(limits);
  if (!ids.length) return [];
  const day = await buildDay(null, now);
  const all: DayRow[] = day.rows.flatMap(r => [r, ...(r.children || [])]);
  const out: Alert[] = [];
  for (const id of ids) {
    const r = all.find(x => x.id === id);
    if (!r || r.actual < limits[id]) continue;
    const cats = new Set([id, ...config.categories.filter(c => c.group === id).map(c => c.id)]);
    const nowMin = day.day.nowMin ?? day.day.minutes; // blocks are in minutes from the day's midnight
    if (!day.blocks.some(b => !b.planned && cats.has(b.cat) && b.e >= nowMin - 30)) continue;
    const share = r.kind === "limit" && r.need !== null && r.need > 0 ? ` Today's share of the weekly limit was ${h1(r.need)}h.` : "";
    const today = localMin(now, config.timezone) < 5 * 60 ? "since midnight" : "today"; // 2 AM gaming is "today" too
    out.push({
      key: `limit:${id}:${day.day.date}`, rule: "limit", id, budgeted: true,
      text: `${r.name}: ${hm(r.actual)} ${today}, at your ${h1(limits[id])}h daily cap.${share}`,
    });
  }
  return out;
}

async function standupAlert(config: AppConfig, cfg: NonNullable<ReturnType<typeof defaults>["standup"]>, now: number): Promise<Alert | null> {
  if (!hasNotion() || !config.board?.notion.tasks) return null;
  const { timezone } = config;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(cfg.at)) throw new Error("alerts.standup.at must be HH:MM");
  const { h, m } = hhmm(cfg.at);
  const at = zonedToUtc(localDateOf(now, timezone), timezone, h, m);
  if (!(at <= now && now < at + cfg.windowHours * HOUR)) return null;
  const digest = await buildStandupDigest(now, config);
  if (!digest.text) return null;
  return { key: `standup:${digest.date}`, rule: "standup", id: "standup", budgeted: false, text: digest.text };
}

/** Every alert that is true at `now`, before mutes, dedupe, quiet hours and the weekly budget. */
export async function evaluateAlerts(now = Date.now(), config: AppConfig = loadConfig()): Promise<Alert[]> {
  if (!config.alerts) return [];
  const a = defaults(config.alerts);
  const [bedtime, pace, standup] = await Promise.all([
    a.bedtime ? bedtimeAlert(config, a.bedtime, now) : null,
    a.pace ? paceAlert(config, a.pace, a.quietHours, now) : null,
    a.standup ? standupAlert(config, a.standup, now).catch(err => {
      console.error("[alerts] standup check failed:", err);
      return null;
    }) : null,
  ]);
  // Up past bedtime: that message already names what you're doing, so no separate gaming/doomscroll one.
  const limits = bedtime ? [] : await limitAlerts(config, a.limits, now);
  return [bedtime, pace, ...limits, standup].filter((x): x is Alert => !!x);
}

// ---------- the log and the send decision ----------

export function logPath(config: AppConfig = loadConfig()): string {
  const p = config.alerts?.logPath ?? "~/.config/command-center/alerts-log.json";
  return p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

export function readLog(path: string): LogEntry[] {
  try { return JSON.parse(readFileSync(path, "utf8")) as LogEntry[]; } catch { return []; }
}

export const isBudgetedRule = (rule: Rule) => rule === "pace" || rule === "limit";

function writeLog(path: string, log: LogEntry[]) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(log.slice(-MAX_LOG), null, 1));
  renameSync(tmp, path);
}

function snoozePath(config: AppConfig): string {
  return `${logPath(config)}.snooze.json`;
}

export function readSnoozedUntil(config: AppConfig, now = Date.now()): number | null {
  try {
    const until: unknown = JSON.parse(readFileSync(snoozePath(config), "utf8"));
    if (typeof until === "number" && Number.isFinite(until) && until > now) return until;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  return null;
}

export function setAlertSnooze(config: AppConfig, snooze: boolean, now = Date.now()): number | null {
  const until = snooze ? now + 24 * HOUR : null;
  const path = snoozePath(config);
  mkdirSync(dirname(path), { recursive: true });
  replaceFile(path, JSON.stringify(until));
  return until;
}

/** What happens to each alert now: send, hold (quiet hours / budget; tried again next check) or skip. */
export function decide(alerts: Alert[], log: LogEntry[], now: number, config: AppConfig, snoozedUntil: number | null = null): Decision[] {
  const a = defaults(config.alerts ?? {});
  const tz = config.timezone;
  const weekStart = zonedToUtc(mondayOf(localDateOf(now, tz)), tz);
  let used = log.filter(e => e.at >= weekStart && isBudgetedRule(e.rule) && e.status !== "failed").length;
  const [qs, qe] = a.quietHours.map(s => hhmm(s).min);
  const t = localMin(now, tz);
  const quiet = qs <= qe ? t >= qs && t < qe : t >= qs || t < qe;
  return alerts.map(alert => {
    if (a.muted.includes(alert.rule) || a.muted.includes(`${alert.rule}:${alert.id}`)) return { alert, action: "skip", reason: "muted" };
    const tries = log.filter(e => e.key === alert.key);
    if (tries.some(e => e.status !== "failed")) return { alert, action: "skip", reason: "already sent" };
    if (tries.length >= MAX_FAILURES) return { alert, action: "skip", reason: `failed ${tries.length} times` };
    if (snoozedUntil !== null && snoozedUntil > now) return { alert, action: "hold", reason: "snoozed" };
    if (alert.budgeted && quiet) return { alert, action: "hold", reason: "quiet hours" };
    if (alert.budgeted && used >= a.weeklyBudget) return { alert, action: "hold", reason: `weekly budget (${a.weeklyBudget}) used` };
    if (alert.budgeted) used++;
    return { alert, action: "send" };
  });
}

/** One check: evaluate, decide, send (or log a dry run), record. Returns what it did. */
export async function runAlertCheck(now = Date.now(), opts: { dryRun?: boolean } = {}): Promise<Decision[]> {
  const config = loadConfig();
  if (!config.alerts) return [];
  const to = defaults(config.alerts).to;
  const path = logPath(config);
  const log = readLog(path);
  const alerts = await evaluateAlerts(now, config);
  const decisions = decide(alerts, log, now, config, readSnoozedUntil(config, now));
  for (const d of decisions.filter(x => x.action === "send")) {
    const entry: LogEntry = { at: now, key: d.alert.key, rule: d.alert.rule, text: d.alert.text, status: "dry-run" };
    if (to && !opts.dryRun) {
      try { await sendIMessage(to, d.alert.text); entry.status = "sent"; }
      catch (err) { entry.status = "failed"; entry.error = (err as Error).message; console.error(`[alerts] ${entry.error}`); }
    }
    log.push(entry);
    console.log(`[alerts] ${entry.status}: ${d.alert.text}`);
  }
  if (decisions.some(x => x.action === "send")) writeLog(path, log);
  return decisions;
}

/** A one-off message to check that iMessage works (and to trigger macOS's permission prompt the first time). */
export async function sendTestMessage(): Promise<{ to: string }> {
  const config = loadConfig();
  const to = defaults(config.alerts ?? {}).to;
  if (!to) throw new Error("Set alerts.imessage.to in config/command-center.json first.");
  await sendIMessage(to, "Command Center: drift alerts are connected. You'll hear from me only when the day drifts.");
  return { to: maskHandle(to) };
}

export function alertSettings(config: AppConfig = loadConfig()) {
  if (!config.alerts) return { enabled: false as const };
  const a = defaults(config.alerts);
  return { enabled: true as const, to: maskHandle(a.to), dryRun: !a.to, checkEveryMin: a.checkEveryMin, weeklyBudget: a.weeklyBudget, quietHours: a.quietHours, muted: a.muted };
}

// ---------- the loop (started once per server process by src/instrumentation.ts) ----------

const g = globalThis as typeof globalThis & { __ccAlertLoop?: boolean };

export function startAlertLoop() {
  if (g.__ccAlertLoop) return;
  g.__ccAlertLoop = true;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    loopStarted("drift-alerts");
    try { await runAlertCheck(); loopFinished("drift-alerts"); }
    catch (err) { console.error("[alerts] check failed:", err); loopFinished("drift-alerts", err); }
    finally { busy = false; }
  };
  const every = Math.max(1, loadConfig().alerts?.checkEveryMin ?? 5) * MIN;
  if (loadConfig().alerts) registerLoop("drift-alerts", every);
  setTimeout(tick, MIN); // let the server finish starting
  setInterval(tick, every).unref();
  console.log(`[alerts] checking every ${every / MIN} min`);
}
