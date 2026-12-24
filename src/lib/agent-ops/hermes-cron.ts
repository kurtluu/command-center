import { stat } from "node:fs/promises";
import { join } from "node:path";
import { classify, graceFor } from "./health.ts";
import { errorSummary, isMissing, safePath, safeRead, sanitize, tildify, timeOf, type Guard } from "./safe.ts";
import type { Collected, Item, Run, Source } from "./types.ts";

const MINUTE = 60_000;
const TICKER_STALE_MS = 5 * MINUTE; // the ticker stamps every minute
const CLAIM_FRESH_MS = 10 * MINUTE;

type Job = Record<string, unknown> & {
  id?: string; name?: string; schedule?: { kind?: string; expr?: string; minutes?: number; run_at?: string; display?: string };
  fire_claim?: { at?: string } | null;
};
type Row = { job_id: string; status: string; claimed_at: string | null; started_at: string | null; finished_at: string | null; error: string | null };

type Sqlite = {
  DatabaseSync: new (path: string, options: { readOnly: boolean }) => {
    prepare(sql: string): { all(...values: string[]): unknown[] };
    close(): void;
  };
};

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Plain words for the common cron shapes; anything else stays as written. */
export function describeCron(expr: string): string {
  const [min, hour, dom, month, dow, extra] = expr.trim().split(/\s+/);
  if (dow === undefined || extra !== undefined || month !== "*") return expr;
  const everyMin = /^\*\/(\d+)$/.exec(min);
  if (everyMin && dom === "*" && dow === "*") return `Every ${everyMin[1]} min${hour === "*" ? "" : `, hours ${hour}`}`;
  if (!/^\d+$/.test(min)) return expr;
  if (hour === "*" && dom === "*" && dow === "*") return `Hourly at :${min.padStart(2, "0")}`;
  if (!/^\d+$/.test(hour)) return expr;
  const at = `${hour.padStart(2, "0")}:${min.padStart(2, "0")}`;
  if (dom !== "*") return dow === "*" && /^\d+$/.test(dom) ? `Monthly on day ${dom} at ${at}` : expr;
  if (dow === "*") return `Daily at ${at}`;
  if (dow === "1-5") return `Weekdays at ${at}`;
  return /^[0-7](,[0-7])*$/.test(dow) ? `${dow.split(",").map(d => DAYS[Number(d)]).join(", ")} at ${at}` : expr;
}

export function describeInterval(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? "Every day" : `Every ${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? "Every hour" : `Every ${minutes / 60} hours`;
  return `Every ${minutes} min`;
}

/** Recent attempts per job from the scheduler's ledger, newest first. Empty when there is no ledger. */
async function readHistory(path: string, guard: Guard, ids: string[]): Promise<{ runs: Map<string, Run[]>; problem?: string }> {
  const runs = new Map<string, Run[]>();
  try {
    const file = await safePath(path, guard);
    await stat(file);
    // The repo's Node types predate node:sqlite, and Node 20 doesn't have it.
    const sqlite = process.getBuiltinModule?.("node:sqlite" as string) as unknown as Sqlite | undefined;
    if (!sqlite) return { runs, problem: "Run history needs Node 24" };
    const { DatabaseSync } = sqlite;
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const query = db.prepare("SELECT job_id, status, claimed_at, started_at, finished_at, error FROM executions WHERE job_id = ? ORDER BY claimed_at DESC LIMIT 10");
      for (const id of ids) {
        runs.set(id, (query.all(id) as unknown as Row[]).map(r => ({
          startedAt: timeOf(r.started_at ?? r.claimed_at), finishedAt: timeOf(r.finished_at), status: sanitize(r.status, 20), error: errorSummary(r.error, guard.home),
        })));
      }
    } finally {
      db.close();
    }
  } catch (e) {
    if (!isMissing(e)) return { runs, problem: "Run history couldn't be read" };
  }
  return { runs };
}

export function toItem(job: Job, { agent, sourceId, history, cronDir, tickerDown, defaultTimezone, now, home }: {
  agent: string; sourceId: string; history: Run[]; cronDir: string; tickerDown?: string; defaultTimezone: string; now: number; home?: string;
}): Item {
  const id = String(job.id ?? job.name ?? "job");
  const schedule = job.schedule ?? {};
  const intervalMs = schedule.kind === "interval" && schedule.minutes ? schedule.minutes * MINUTE : null;
  const lastRunAt = timeOf(job.last_run_at);
  const nextRunAt = timeOf(job.next_run_at);
  const paused = job.enabled === false || job.state === "paused" || !!job.paused_at;
  const completed = job.state === "completed";
  const claimedAt = timeOf(job.fire_claim?.at);
  const latest = history[0];
  const running = latest?.status === "running" || latest?.status === "claimed" || (claimedAt !== null && now - claimedAt < CLAIM_FRESH_MS);
  const status = String(job.last_status ?? "");
  const lastResult = status === "ok" || status === "delivery_failed" ? "success" : status === "error" || job.state === "error" ? "failure" : null;
  const period = intervalMs ?? (nextRunAt && lastRunAt && nextRunAt > lastRunAt ? nextRunAt - lastRunAt : null);
  const { health, reasons } = classify({
    now, enabled: !(paused || completed), running, lastResult, lastRunAt, nextRunAt, intervalMs,
    graceMs: typeof job.grace_minutes === "number" ? job.grace_minutes * MINUTE : graceFor(period),
    serviceDown: tickerDown,
    degraded: status === "delivery_failed" ? "Ran, but delivering the result failed" : undefined,
  });
  const finished = history.find(r => r.startedAt && r.finishedAt);
  const raw = schedule.expr ?? (schedule.minutes ? `every ${schedule.minutes}m` : schedule.run_at ?? String(job.schedule_display ?? ""));
  return {
    id: `cron:${agent}:${id}`, kind: "automation", type: "Hermes cron", agent, sourceId,
    name: sanitize(job.name, 80) || sanitize(id, 80), health, reasons: completed ? ["Finished: no more runs"] : reasons,
    enabled: !(paused || completed), lastRunAt, nextRunAt: paused || completed ? null : nextRunAt,
    schedule: schedule.expr ? describeCron(schedule.expr) : intervalMs ? describeInterval(schedule.minutes!) : sanitize(job.schedule_display ?? schedule.display ?? raw, 80),
    rawSchedule: sanitize(raw, 80), timezone: sanitize(job.timezone, 60) || defaultTimezone,
    lastDurationMs: finished ? finished.finishedAt! - finished.startedAt! : null,
    lastResult: sanitize(status, 30) || undefined,
    failures: typeof job.failure_streak === "number" ? job.failure_streak : null,
    error: errorSummary(job.last_error ?? job.last_delivery_error, home),
    location: tildify(join(cronDir, "output", /^[\w-]+$/.test(id) ? id : ""), home),
    history,
  };
}

/** One profile's cron store: <home>/cron/jobs.json, its run ledger and the scheduler's heartbeat file. */
export async function collectHermesCron(profile: { agent: string; home: string }, guard: Guard, defaultTimezone: string, now = Date.now()): Promise<Collected> {
  const cronDir = join(profile.home, "cron");
  const sourceId = `cron:${profile.agent}`;
  const source: Source = { id: sourceId, label: `${profile.agent} Hermes cron`, agent: profile.agent, checkedAt: now, state: "ok" };
  const file = join(cronDir, "jobs.json");
  try {
    const data = JSON.parse(await safeRead(file, guard, 5 * 1024 * 1024)) as unknown;
    const list = Array.isArray(data) ? data : (data as { jobs?: unknown })?.jobs;
    const jobs = (Array.isArray(list) ? list : list && typeof list === "object" ? Object.entries(list).map(([id, j]) => ({ id, ...(j as object) })) : null) as Job[] | null;
    if (!jobs) throw new Error("jobs.json has no jobs list");
    source.dataAt = (await stat(await safePath(file, guard))).mtimeMs;

    let tickerDown: string | undefined;
    try {
      const beat = Number((await safeRead(join(cronDir, "ticker_heartbeat"), guard, 1000)).trim().split(/\s+/)[0]) * 1000;
      if (Number.isFinite(beat) && beat > 0) {
        source.dataAt = beat;
        if (now - beat > TICKER_STALE_MS) tickerDown = "Hermes scheduler isn't ticking";
      }
    } catch (e) {
      if (!isMissing(e)) throw e;
    }

    const valid = jobs.filter(j => j && typeof j === "object");
    const { runs, problem } = await readHistory(join(cronDir, "executions.db"), guard, valid.map(j => String(j.id ?? "")));
    source.detail = [`${valid.length} jobs`, tickerDown, problem].filter(Boolean).join(" · ");
    if (tickerDown) source.state = "stale";
    const items = valid.map(job => toItem(job, {
      agent: profile.agent, sourceId, history: runs.get(String(job.id ?? "")) ?? [], cronDir, tickerDown, defaultTimezone, now, home: guard.home,
    }));
    return { sources: [source], items };
  } catch (e) {
    if (isMissing(e)) return { sources: [{ ...source, state: "not-found", detail: "No jobs.json" }], items: [] };
    const detail = e instanceof SyntaxError ? "jobs.json is not valid JSON" : sanitize((e as Error).message, 200, guard.home);
    return { sources: [{ ...source, state: "error", detail }], items: [] };
  }
}
