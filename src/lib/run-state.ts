// Which agent cards this server process is running right now. Kept in its own module so board.ts and agents.ts
// can both read it without importing each other, and on globalThis because Next.js can load a separate copy of a
// module per route: the run route and the board route must see the same map. Memory only: after a restart it
// starts empty, and board.ts treats a card still on "Running" in Notion as interrupted.
type CancellableRun = { cancel: () => Promise<void>; stop?: () => void };

const g = globalThis as typeof globalThis & {
  __ccAgentRuns?: Map<string, number>;
  __ccAgentCancels?: Map<string, CancellableRun>;
};

export const running: Map<string, number> = (g.__ccAgentRuns ??= new Map()); // card id → started at
export const cancellable = (g.__ccAgentCancels ??= trackCancellableRuns());

export const isRunning = (id: string) => running.has(id);

function trackCancellableRuns() {
  const runs = new Map<string, CancellableRun>();
  const stopRuns = () => {
    for (const { stop } of runs.values()) {
      try { stop?.(); }
      catch { console.error("Could not stop an agent process during shutdown."); }
    }
  };

  process.on("exit", stopRuns);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const stopOnSignal = () => {
      stopRuns();
      if (process.listenerCount(signal) === 1) {
        process.removeListener(signal, stopOnSignal);
        process.kill(process.pid, signal);
      }
    };
    process.prependListener(signal, stopOnSignal);
  }
  return runs;
}
