// What the server's background loops last did, for the Agent Ops page. Memory only: empty after a restart.
export type LoopId = "pr-merge" | "auto-run" | "recurring-cards" | "drift-alerts" | "board-heartbeat";
export type LoopStatus = {
  intervalMs: number;
  startedAt: number;
  runningSince?: number;
  runs: { startedAt: number; finishedAt: number; status: "completed" | "failed"; error?: string }[];
};

const g = globalThis as typeof globalThis & { __ccLoopStatus?: Map<LoopId, LoopStatus> };
export const loopStatus: Map<LoopId, LoopStatus> = (g.__ccLoopStatus ??= new Map());

export function registerLoop(id: LoopId, intervalMs: number, now = Date.now()) {
  if (!loopStatus.has(id)) loopStatus.set(id, { intervalMs, startedAt: now, runs: [] });
}

export function loopStarted(id: LoopId) {
  const status = loopStatus.get(id);
  if (status) status.runningSince = Date.now();
}

export function loopFinished(id: LoopId, error?: unknown) {
  const status = loopStatus.get(id);
  if (!status) return;
  const finishedAt = Date.now();
  status.runs.unshift({
    startedAt: status.runningSince ?? finishedAt, finishedAt,
    ...(error === undefined ? { status: "completed" } : { status: "failed", error: error instanceof Error ? error.message : String(error) }),
  });
  status.runs.length = Math.min(status.runs.length, 10);
  delete status.runningSince;
}
