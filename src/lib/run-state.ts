// Which agent cards this server process is running right now. Kept in its own module so board.ts and agents.ts
// can both read it without importing each other, and on globalThis because Next.js can load a separate copy of a
// module per route: the run route and the board route must see the same map. Memory only: after a restart it
// starts empty, and board.ts treats a card still on "Running" in Notion as interrupted.
const g = globalThis as typeof globalThis & {
  __ccAgentRuns?: Map<string, number>;
  __ccAgentCancels?: Map<string, () => Promise<void>>;
};

export const running: Map<string, number> = (g.__ccAgentRuns ??= new Map()); // card id → started at
export const cancellable = (g.__ccAgentCancels ??= new Map());

export const isRunning = (id: string) => running.has(id);
