// launchd agents and the user's crontab. Only labels, schedules and exit state leave this module: never a command
// line or a plist's environment.
import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { classify } from "./health.ts";
import { describeCron } from "./hermes-cron.ts";
import { isMissing, safePath, safeRead, sanitize, tildify, type Guard } from "./safe.ts";
import type { Collected, Item, Source } from "./types.ts";

export type Exec = (command: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

export const exec: Exec = (command, args) => new Promise((resolve, reject) => {
  execFile(command, args, { timeout: 3000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
    if (error && typeof error.code !== "number") reject(error);
    else resolve({ code: error ? (error.code as number) : 0, stdout, stderr });
  });
});

type Plist = string | number | boolean | Plist[] | { [key: string]: Plist };

/** Enough of the XML property list format for LaunchAgents. */
export function parsePlist(xml: string): Plist {
  const tokens = xml.replace(/<!--[\s\S]*?-->/g, "").match(/<[^>]+>|[^<]+/g) ?? [];
  let i = 0;
  const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const nextTag = () => {
    while (i < tokens.length && (!tokens[i].startsWith("<") || /^<[?!]|^<\/?plist/.test(tokens[i]))) i++;
    if (i >= tokens.length) throw new Error("Invalid property list");
    return tokens[i++];
  };
  const text = () => (tokens[i]?.startsWith("<") ? "" : unescape(tokens[i++] ?? ""));
  function value(tag: string): Plist {
    if (tag === "<true/>") return true;
    if (tag === "<false/>") return false;
    if (/^<(dict|array|string)\/>$/.test(tag)) return tag === "<dict/>" ? {} : tag === "<array/>" ? [] : "";
    if (tag === "<dict>") {
      const out: { [key: string]: Plist } = {};
      for (let t = nextTag(); t !== "</dict>"; t = nextTag()) {
        if (t !== "<key>") throw new Error("Invalid property list");
        const key = text();
        nextTag();
        out[key] = value(nextTag());
      }
      return out;
    }
    if (tag === "<array>") {
      const out: Plist[] = [];
      for (let t = nextTag(); t !== "</array>"; t = nextTag()) out.push(value(t));
      return out;
    }
    const name = /^<(string|integer|real|date|data)>$/.exec(tag)?.[1];
    if (!name) throw new Error("Invalid property list");
    const body = text();
    nextTag();
    return name === "integer" || name === "real" ? Number(body) : body;
  }
  return value(nextTag());
}

type Calendar = { Minute?: number; Hour?: number; Day?: number; Weekday?: number; Month?: number };

/** The next time (server's local zone, as launchd uses) that matches any StartCalendarInterval entry. */
export function nextCalendarRun(entries: Calendar[], now: number): number | null {
  const start = Math.floor(now / 60_000) * 60_000 + 60_000;
  for (let t = start; t < start + 8 * 86_400_000; t += 60_000) {
    const d = new Date(t);
    if (entries.some(e => (e.Minute === undefined || e.Minute === d.getMinutes()) && (e.Hour === undefined || e.Hour === d.getHours())
      && (e.Day === undefined || e.Day === d.getDate()) && (e.Weekday === undefined || e.Weekday % 7 === d.getDay())
      && (e.Month === undefined || e.Month === d.getMonth() + 1))) return t;
  }
  return null;
}

/** The most recent matching time at or before now. */
function previousCalendarRun(entries: Calendar[], now: number): number | null {
  for (let back = 1; back <= 8; back++) {
    let t = nextCalendarRun(entries, now - back * 86_400_000);
    if (t === null || t > now) continue;
    for (let next = nextCalendarRun(entries, t); next !== null && next <= now; next = nextCalendarRun(entries, t)) t = next;
    return t;
  }
  return null;
}

const calendarText = (e: Calendar) => describeCron([e.Minute ?? "*", e.Hour ?? "*", e.Day ?? "*", e.Month ?? "*", e.Weekday ?? "*"].join(" "));

export type LaunchdOptions = {
  dir: string; prefixes: string[]; onDemand: string[]; owners: Record<string, string>; timezone: string;
  guard: Guard; exec: Exec; uid: number; now?: number;
};

export async function collectLaunchd({ dir, prefixes, onDemand, owners, timezone, guard, exec, uid, now = Date.now() }: LaunchdOptions): Promise<Collected> {
  const source: Source = { id: "launchd", label: "launchd agents", checkedAt: now, state: "ok" };
  let files: string[];
  try {
    files = (await readdir(await safePath(dir, guard))).filter(f => f.endsWith(".plist") && prefixes.some(p => f.startsWith(p))).sort();
  } catch (e) {
    if (isMissing(e)) return { sources: [{ ...source, state: "not-found", detail: "No LaunchAgents folder" }], items: [] };
    return { sources: [{ ...source, state: "error", detail: sanitize((e as Error).message, 200, guard.home) }], items: [] };
  }

  const domain = `gui/${uid}`;
  const disabled = await exec("launchctl", ["print-disabled", domain]).then(r => (r.code === 0 ? r.stdout : null), () => null);
  let unreadable = 0;
  const items = await Promise.all(files.map(async (file): Promise<Item> => {
    const fallback = file.slice(0, -".plist".length);
    const base: Item = { id: `launchd:${fallback}`, kind: "automation", type: "launchd", agent: "Unassigned", sourceId: source.id, name: fallback, health: "unknown", reasons: [] };
    let plist: Record<string, Plist>;
    try {
      let xml = await safeRead(join(dir, file), guard);
      if (xml.startsWith("bplist")) xml = (await exec("plutil", ["-convert", "xml1", "-o", "-", join(dir, file)])).stdout;
      plist = parsePlist(xml) as Record<string, Plist>;
    } catch {
      unreadable++;
      return { ...base, agent: owners[fallback] ?? base.agent, reasons: ["Its plist couldn't be read"] };
    }
    const label = typeof plist.Label === "string" ? plist.Label : fallback;
    const alwaysOn = plist.KeepAlive === true;
    const intervalSec = typeof plist.StartInterval === "number" ? plist.StartInterval : null;
    const calendar = plist.StartCalendarInterval ? [plist.StartCalendarInterval].flat() as Calendar[] : [];

    let print: { code: number; stdout: string } | null = null;
    try { print = await exec("launchctl", ["print", `${domain}/${label}`]); }
    catch { /* launchctl unavailable: stays unknown */ }
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const off = new RegExp(`"${escaped}" => (disabled|true)\\b`).test(disabled ?? "") || (plist.Disabled === true && print?.code !== 0);
    const loaded = print?.code === 0;
    const running = loaded && /^\s*state = running$/m.test(print!.stdout);
    const exit = loaded ? /^\s*last exit code = (-?\d+)/m.exec(print!.stdout)?.[1] : undefined;

    // launchd keeps no run timestamps; a log written since the latest slot is the only proof a run happened.
    let lastRunAt: number | null = null;
    for (const path of [plist.StandardOutPath, plist.StandardErrorPath]) {
      if (typeof path !== "string") continue;
      try { lastRunAt = Math.max(lastRunAt ?? 0, (await stat(await safePath(path, guard))).mtimeMs); }
      catch { /* no log yet, or outside what may be read */ }
    }
    const previous = calendar.length ? previousCalendarRun(calendar, now) : intervalSec ? now - intervalSec * 1000 : null;
    const fresh = lastRunAt !== null && previous !== null && lastRunAt >= previous - 60_000;
    const nextRunAt = calendar.length && !off && loaded ? nextCalendarRun(calendar, now) : null;

    let verdict = classify({
      now, enabled: off ? false : print === null || (print.code !== 0 && print.code !== 113) ? null : true,
      running: running && !alwaysOn,
      serviceDown: print && print.code === 113 && !onDemand.includes(label) ? "Not loaded in launchd" : alwaysOn && loaded && !running ? "Service process is down" : undefined,
      alwaysOn, up: running,
      lastResult: exit === undefined ? null : exit === "0" ? "success" : "failure",
      lastRunAt: fresh ? lastRunAt : null, nextRunAt, intervalMs: intervalSec ? intervalSec * 1000 : null,
    });
    if (print?.code === 113 && onDemand.includes(label)) verdict = { health: "unknown", reasons: ["On demand: not loaded right now"] };

    const schedule = alwaysOn ? "Always running" : calendar.length ? calendar.map(calendarText).join("; ")
      : intervalSec ? (intervalSec % 60 ? `Every ${intervalSec}s` : `Every ${intervalSec / 60} min`) : "On demand";
    const log = typeof plist.StandardErrorPath === "string" ? plist.StandardErrorPath : plist.StandardOutPath;
    return {
      ...base, id: `launchd:${label}`, name: sanitize(label, 80), agent: owners[label] ?? base.agent, ...verdict,
      schedule, rawSchedule: alwaysOn ? "KeepAlive" : calendar.length ? sanitize(JSON.stringify(calendar), 200) : intervalSec ? `StartInterval=${intervalSec}` : "RunAtLoad / on demand",
      timezone, enabled: off ? false : loaded ? true : null, lastRunAt, nextRunAt,
      lastResult: exit === undefined ? undefined : `exit ${exit}`,
      error: exit && exit !== "0" && verdict.health === "failing" ? `Exited with status ${exit}` : undefined,
      location: typeof log === "string" ? tildify(log, guard.home) : undefined,
    };
  }));
  source.detail = `${items.length} agents${unreadable ? `, ${unreadable} unreadable` : ""}`;
  if (unreadable) source.state = "error";
  return { sources: [source], items };
}

export async function collectCrontab({ exec, timezone, now = Date.now(), home }: { exec: Exec; timezone: string; now?: number; home?: string }): Promise<Collected> {
  const source: Source = { id: "crontab", label: "crontab", checkedAt: now, state: "ok" };
  let out: { code: number; stdout: string; stderr: string };
  try { out = await exec("crontab", ["-l"]); }
  catch { return { sources: [{ ...source, state: "not-found", detail: "crontab isn't available" }], items: [] }; }
  if (out.code !== 0 && !/no crontab/i.test(out.stderr)) {
    return { sources: [{ ...source, state: "error", detail: sanitize(out.stderr, 200, home) || "crontab -l failed" }], items: [] };
  }
  let zone = timezone;
  const items: Item[] = [];
  for (const line of out.code === 0 ? out.stdout.split("\n") : []) {
    const text = line.trim();
    const tz = /^(?:CRON_TZ|TZ)\s*=\s*["']?([\w/+-]+)/.exec(text);
    if (tz) zone = tz[1];
    const match = /^(@\w+|(?:\S+\s+){4}\S+)\s+(.+)$/.exec(text);
    if (!match || text.startsWith("#") || /^\w+\s*=/.test(text)) continue;
    const script = match[2].split(/\s+/).find(part => /\.(sh|py|mjs|js|ts|rb)$/.test(part)) ?? match[2].split(/\s+/)[0];
    items.push({
      id: `crontab:${items.length}`, kind: "automation", type: "crontab", agent: "Unassigned", sourceId: source.id,
      name: sanitize(basename(script), 80) || "cron entry", health: "unknown", reasons: ["crontab keeps no run history"],
      schedule: match[1].startsWith("@") ? match[1] : describeCron(match[1]), rawSchedule: sanitize(match[1], 80), timezone: zone, enabled: true,
    });
  }
  return { sources: [{ ...source, detail: `${items.length} entries` }], items };
}
