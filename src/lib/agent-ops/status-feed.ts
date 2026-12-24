// The publisher contract for agents this machine can't inspect: one JSON file per agent in the status folder.
// { "schemaVersion": 1, "agent": "Aiden", "publishedAt": ISO, "ttlMinutes": 60,
//   "skills": [{ "name", "description"?, "hash"?, "version"?, "updatedAt"? }],
//   "automations": [{ "name", "schedule"?, "timezone"?, "enabled", "running"?, "lastRunAt"?, "nextRunAt"?,
//                     "lastResult"?: "success"|"failure", "lastDurationMs"?, "error"?, "link"? }],
//   "work": [{ "title", "source"?, "status", "startedAt"?, "updatedAt"?, "link"? }] }
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { classify } from "./health.ts";
import { errorSummary, isMissing, safePath, safeRead, sanitize, tildify, timeOf, type Guard } from "./safe.ts";
import type { Collected, Item, Source } from "./types.ts";

type Entry = Record<string, unknown>;
const entries = (v: unknown): Entry[] => (Array.isArray(v) ? v.filter((e): e is Entry => !!e && typeof e === "object").slice(0, 500) : []);

/** Only plain web links; query strings and credentials are dropped. */
export function safeLink(v: unknown): string | undefined {
  if (typeof v !== "string" || !URL.canParse(v)) return undefined;
  const url = new URL(v);
  return url.protocol === "https:" || url.protocol === "http:" ? `${url.origin}${url.pathname}` : undefined;
}

export function parseStatus(data: unknown, { agents, now, sourceId, home }: { agents: string[]; now: number; sourceId: string; home?: string }) {
  const doc = (data ?? {}) as Entry;
  const agent = agents.find(a => a.toLowerCase() === String(doc.agent).toLowerCase());
  const publishedAt = timeOf(doc.publishedAt);
  if (doc.schemaVersion !== 1) throw new Error("Unsupported schemaVersion");
  if (!agent) throw new Error("Agent isn't in the allowlisted registry");
  if (publishedAt === null) throw new Error("publishedAt is missing");
  const ttl = typeof doc.ttlMinutes === "number" && doc.ttlMinutes > 0 ? doc.ttlMinutes : 60;
  const stale = now - publishedAt > ttl * 60_000;
  const s = (v: unknown, max = 80) => sanitize(v, max, home);
  const common = (kind: Item["kind"], name: string, n: number) => ({ id: `feed:${agent}:${kind}:${n}`, kind, agent, sourceId, name });
  const items: Item[] = [
    ...entries(doc.skills).map((e, n): Item => ({
      ...common("skill", s(e.name) || "unnamed", n), description: s(e.description, 240), version: s(e.version, 30) || undefined,
      hash: /^[a-f0-9]{8,64}$/i.test(String(e.hash)) ? String(e.hash).slice(0, 12).toLowerCase() : undefined,
      updatedAt: timeOf(e.updatedAt), parse: "ok", health: stale ? "warning" : "healthy", reasons: stale ? ["Stale source data"] : [], location: "Published status file",
    })),
    ...entries(doc.automations).map((e, n): Item => {
      const lastResult = e.lastResult === "success" || e.lastResult === "failure" ? e.lastResult : null;
      const lastRunAt = timeOf(e.lastRunAt), nextRunAt = timeOf(e.nextRunAt);
      const enabled = typeof e.enabled === "boolean" ? e.enabled : null;
      return {
        ...common("automation", s(e.name) || "unnamed", n), type: "Published", ...classify({ now, enabled, running: e.running === true, lastResult, lastRunAt, nextRunAt, stale }),
        schedule: s(e.schedule) || undefined, rawSchedule: s(e.schedule) || undefined, timezone: s(e.timezone, 60) || undefined, enabled,
        lastRunAt, nextRunAt, lastResult: lastResult ?? undefined, lastDurationMs: typeof e.lastDurationMs === "number" ? e.lastDurationMs : null,
        error: errorSummary(e.error, home), link: safeLink(e.link),
      };
    }),
    ...entries(doc.work).map((e, n): Item => {
      const status = s(e.status, 30) || "unknown";
      const health = stale ? "warning" : /^(running|in.?progress|active)$/i.test(status) ? "running" : /block|fail/i.test(status) ? "warning" : /done|complete/i.test(status) ? "healthy" : "unknown";
      return {
        ...common("work", s(e.title, 140) || "Untitled", n), type: s(e.source, 40) || "Status feed", status, health,
        reasons: stale ? ["Stale source data"] : [], startedAt: timeOf(e.startedAt), updatedAt: timeOf(e.updatedAt) ?? publishedAt, link: safeLink(e.link),
      };
    }),
  ];
  return { agent, publishedAt, stale, items };
}

export async function collectStatusFeeds(dir: string, agents: string[], guard: Guard, now = Date.now()): Promise<Collected> {
  const folder: Source = { id: "feed", label: `Status feed (${tildify(dir, guard.home)})`, checkedAt: now, state: "ok" };
  let files: string[];
  try { files = (await readdir(await safePath(dir, guard))).filter(f => /^[\w.-]+\.json$/.test(f)).sort(); }
  catch (e) {
    const missing = isMissing(e);
    return { sources: [{ ...folder, state: missing ? "not-found" : "error", detail: missing ? "No agent has published yet" : sanitize((e as Error).message, 200, guard.home) }], items: [] };
  }
  const results = await Promise.all(files.map(async file => {
    const source: Source = { id: `feed:${file}`, label: `Status file ${sanitize(file, 60)}`, checkedAt: now, state: "ok" };
    try {
      const { agent, publishedAt, stale, items } = parseStatus(JSON.parse(await safeRead(join(dir, file), guard)), { agents, now, sourceId: source.id, home: guard.home });
      const detail = stale ? "Not republished within its TTL" : `${items.length} items`;
      return { source: { ...source, agent, dataAt: publishedAt, detail, state: stale ? "stale" as const : "ok" as const }, items };
    } catch (e) {
      const detail = e instanceof SyntaxError ? "Not valid JSON" : sanitize((e as Error).message, 200, guard.home);
      return { source: { ...source, state: "error" as const, detail }, items: [] };
    }
  }));
  return { sources: [{ ...folder, detail: `${files.length} files` }, ...results.map(r => r.source)], items: results.flatMap(r => r.items) };
}
