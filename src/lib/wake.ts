import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { loadConfig } from "./config.ts";
import { addDays, isoDate, localDateOf, mondayOf, parseIsoDate } from "./time.ts";

/**
 * Wake-up streak: a Markdown note (written by a separate script; scored on the start of the day, when
 * /morning-brief runs, with the Whoop wake time and the Wake Lag between them) whose
 * frontmatter holds the rules, the level and the last ~4 weeks of days. This reads it and works out
 * what "today" means right now, so the card stays right even when the note was last written yesterday.
 *
 * Expected frontmatter (values are JSON or bare strings):
 *   start_date, as_of ("YYYY-MM-DD"), level, max_level, target, target_next_week ("HH:MM"),
 *   streak, best_streak, level_up_hits, recent: [{date, woke, started, lag, target, result: hit|miss|baseline|pending}]
 */

export type WakeDay = {
  date: string;
  woke: string | null; // Whoop wake time
  started?: string | null; // when /morning-brief ran: what's scored
  lag?: number | null; // Wake Lag, minutes from waking to Prep start
  target: string | null;
  result: "hit" | "miss" | "baseline" | "pending" | "none";
};

export type Wake =
  | { state: "off" }
  | { state: "error"; message: string }
  | {
      state: "ok";
      today: WakeDay;
      target: string; // today's target, HH:MM
      level: number;
      maxLevel: number;
      streak: number;
      bestStreak: number;
      weekHits: number;
      weekNeeded: number;
      gamingUnlocked: boolean;
      dontMissTwice: boolean; // yesterday was a miss and today isn't scored yet
      started: boolean;
      startDate: string;
      days: WakeDay[]; // the last 14 days, oldest first
    };

function frontmatter(text: string): Record<string, unknown> {
  if (!text.startsWith("---\n")) return {};
  const end = text.indexOf("\n---", 4);
  if (end === -1) return {};
  const out: Record<string, unknown> = {};
  for (const line of text.slice(4, end).split("\n")) {
    const m = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!m) continue;
    const raw = m[2].trim();
    try { out[m[1]] = JSON.parse(raw); } catch { out[m[1]] = raw; }
  }
  return out;
}

export function logPath(): string | null {
  const p = process.env.WAKE_LOG_PATH || loadConfig().wake?.logPath;
  if (!p) return null;
  return p.startsWith("~/") ? homedir() + p.slice(1) : p;
}

/**
 * Async with a timeout on purpose: on macOS a background service reading a privacy-protected folder
 * (~/Documents, ~/Desktop) blocks until someone answers a prompt. A sync read froze the whole server.
 * Point logPath at a copy outside those folders (the streak script writes one to ~/.local/share).
 */
export async function getWake(now = Date.now()): Promise<Wake> {
  const path = logPath();
  if (!path) return { state: "off" };
  try {
    const text = await Promise.race([
      readFile(/* turbopackIgnore: true */ path, "utf8"),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out reading the wake log")), 3000)),
    ]);
    return computeWake(frontmatter(text), loadConfig().timezone, now);
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    return { state: "error", message: err.code === "ENOENT" ? "wake log not found" : err.message };
  }
}

export function computeWake(fm: Record<string, unknown>, tz: string, now: number): Wake {
  const recent = (Array.isArray(fm.recent) ? fm.recent : []) as WakeDay[];
  const today = localDateOf(now, tz);
  const todayIso = isoDate(today);
  const yesterdayIso = isoDate(addDays(today, -1));
  const startDate = String(fm.start_date || "");
  const asOf = parseIsoDate(String(fm.as_of || "")) ?? today;
  const started = todayIso >= startDate;
  const byDate = new Map(recent.map(d => [d.date, d]));

  // The note's level/target are as of its last write. A later week uses the target it already earned.
  const sameWeek = isoDate(mondayOf(today)) === isoDate(mondayOf(asOf));
  const target = String((sameWeek ? fm.target : fm.target_next_week) || fm.target || "");
  const level = Number(fm.level || 1) + (!sameWeek && fm.target_next_week !== fm.target ? 1 : 0);

  const todayRow: WakeDay = byDate.get(todayIso) ?? { date: todayIso, woke: null, target: started ? target : null, result: started ? "pending" : "none" };

  // Past days with no score are misses once the streak has started.
  const days: WakeDay[] = [];
  for (let i = 13; i >= 0; i--) {
    const iso = isoDate(addDays(today, -i));
    const row = byDate.get(iso);
    if (iso === todayIso) days.push(todayRow);
    else if (row && row.result !== "pending") days.push(row);
    else if (row) days.push({ ...row, result: iso >= startDate ? "miss" : "none" });
    else days.push({ date: iso, woke: null, target: null, result: iso >= startDate ? "miss" : "none" });
  }

  // Streak: consecutive hits ending yesterday (or today, once scored). A pending today doesn't break it.
  let streak = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    const d = days[i];
    if (d.result === "pending") continue;
    if (d.result !== "hit") break;
    streak++;
  }
  if (days.every(d => d.result === "hit" || d.result === "pending")) {
    streak = Math.max(streak, Number(fm.streak || 0)); // a streak longer than the 14 days shown
  }

  const monday = isoDate(mondayOf(today));
  const weekHits = days.filter(d => d.date >= monday && d.result === "hit").length;
  const yesterday = days.find(d => d.date === yesterdayIso);

  return {
    state: "ok",
    today: todayRow,
    target,
    level,
    maxLevel: Number(fm.max_level || level),
    streak,
    bestStreak: Math.max(Number(fm.best_streak || 0), streak),
    weekHits,
    weekNeeded: Number(fm.level_up_hits || 5),
    gamingUnlocked: todayRow.result === "hit",
    dontMissTwice: todayRow.result === "pending" && yesterday?.result === "miss",
    started,
    startDate,
    days,
  };
}
