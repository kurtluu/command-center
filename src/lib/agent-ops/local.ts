// Command Center's own telemetry: its background loops, saved agent runs and agent cards on the board.
import { listBoardRuns, type BoardRun } from "../board-runs.ts";
import { AIFRED_JR, type Card } from "../board-shared.ts";
import { loopStatus, type LoopId, type LoopStatus } from "../loop-status.ts";
import { classify } from "./health.ts";
import { errorSummary, sanitize } from "./safe.ts";
import { safeLink } from "./status-feed.ts";
import type { Collected, Item, Source } from "./types.ts";

export type LoopSpec = { id: LoopId; name: string; agent: string; enabled: boolean; why?: string };

export function loopItems(specs: LoopSpec[], { now, timezone, statuses = loopStatus }: { now: number; timezone: string; statuses?: Map<LoopId, LoopStatus> }): Collected {
  const items = specs.map((spec): Item => {
    const status = statuses.get(spec.id);
    const last = status?.runs[0];
    // the board heartbeat is only known from the calls it makes, so it is on once seen
    const enabled = !spec.enabled ? false : status ? true : null;
    const intervalMs = status?.intervalMs ?? null;
    const verdict = classify({
      now, enabled, running: status?.runningSince !== undefined, intervalMs,
      lastResult: last ? (last.status === "failed" ? "failure" : "success") : null,
      lastRunAt: last?.finishedAt ?? null,
    });
    let failures = 0;
    for (const run of status?.runs ?? []) { if (run.status !== "failed") break; failures++; }
    const minutes = intervalMs ? intervalMs / 60_000 : null;
    return {
      id: `loop:${spec.id}`, kind: "automation", type: "Command Center", agent: spec.agent, sourceId: "command-center-loops", name: spec.name,
      ...verdict,
      reasons: !spec.enabled ? [spec.why ?? "Turned off"] : !status ? ["Not seen since this server started"] : verdict.reasons,
      schedule: minutes ? `Every ${minutes} min` : undefined, rawSchedule: intervalMs ? `${intervalMs} ms` : undefined, timezone, enabled,
      lastRunAt: last?.finishedAt ?? null, nextRunAt: enabled && last && intervalMs ? last.startedAt + intervalMs : null,
      lastDurationMs: last ? last.finishedAt - last.startedAt : null, lastResult: last?.status, failures: status ? failures : null,
      error: last?.status === "failed" ? errorSummary(last.error) : undefined,
      history: status?.runs.map(r => ({ startedAt: r.startedAt, finishedAt: r.finishedAt, status: r.status, error: errorSummary(r.error) })),
    };
  });
  return { sources: [{ id: "command-center-loops", label: "Command Center loops", checkedAt: now, state: "ok", detail: "In memory since the server started" }], items };
}

const runAgent = (agent: string) => (agent === AIFRED_JR ? "Aifred Jr" : agent === "Auto" ? "Linus" : agent);

export function runItems(runs: BoardRun[], now: number): Collected {
  const seen = new Map<string, number>();
  const items: Item[] = [];
  for (const run of runs) {
    const agent = runAgent(run.agent);
    const count = seen.get(agent) ?? 0;
    if (count >= 10) continue;
    seen.set(agent, count + 1);
    items.push({
      id: `run:${run.file}`, kind: "work", type: "Command Center run", agent, sourceId: "runs", name: sanitize(run.title, 140),
      status: run.status, health: run.status === "failed" ? "warning" : run.status === "completed" ? "healthy" : "unknown",
      reasons: run.status === "failed" ? ["Run failed"] : run.status === "dispatched" ? ["Handed off; the result isn't tracked here"] : [],
      startedAt: Date.parse(run.started), updatedAt: Date.parse(run.finished), link: "/board",
    });
  }
  const dataAt = runs.length ? Date.parse(runs[0].finished) : null;
  return { sources: [{ id: "runs", label: "Command Center agent runs", checkedAt: now, state: "ok", dataAt, detail: `${runs.length} saved runs` }], items };
}

export function cardItems(cards: Card[], running: Map<string, number>): Item[] {
  return cards.flatMap((card): Item[] => {
    if (!card.agent || card.column === "done" || card.column === "backlog" || card.column === "week") return [];
    const startedAt = running.get(card.id) ?? null;
    const failed = card.result?.startsWith("Run failed") ?? false;
    return [{
      id: `card:${card.id}`, kind: "work", type: "Command Center board", agent: runAgent(card.agent), sourceId: "board",
      name: sanitize(card.title, 140), status: startedAt ? "Running" : sanitize(card.status, 30),
      health: startedAt ? "running" : failed ? "warning" : "unknown", reasons: failed ? ["Run failed"] : !startedAt && card.status === "Running" ? ["Marked running on the board, but no live run is seen"] : [],
      startedAt, updatedAt: null, link: safeLink(card.url) ?? "/board",
    }];
  });
}

export function collectRuns(now = Date.now()): Collected {
  try { return runItems(listBoardRuns(false), now); }
  catch {
    const source: Source = { id: "runs", label: "Command Center agent runs", checkedAt: now, state: "error", detail: "The results folder couldn't be read" };
    return { sources: [source], items: [] };
  }
}
