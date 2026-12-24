export type Health = "healthy" | "warning" | "failing" | "disabled" | "unknown" | "running";
export type Kind = "skill" | "automation" | "work";
export type ParseState = "ok" | "broken" | "missing-ref";

export type Run = { startedAt: number | null; finishedAt: number | null; status: string; error?: string };

export type Item = {
  id: string;
  kind: Kind;
  agent: string;
  name: string;
  health: Health;
  reasons: string[];
  sourceId: string;
  description?: string;
  type?: string; // "Hermes cron", "launchd", …
  location?: string;
  link?: string;
  updatedAt?: number | null;
  // skills
  version?: string;
  hash?: string;
  parse?: ParseState;
  duplicate?: boolean;
  drifted?: boolean;
  // automations
  schedule?: string;
  rawSchedule?: string;
  timezone?: string;
  enabled?: boolean | null;
  lastRunAt?: number | null;
  nextRunAt?: number | null;
  lastDurationMs?: number | null;
  lastResult?: string;
  failures?: number | null;
  error?: string;
  history?: Run[];
  // work
  status?: string;
  startedAt?: number | null;
};

export type SourceState = "ok" | "error" | "stale" | "not-found";

export type Source = {
  id: string;
  label: string;
  agent?: string;
  state: SourceState;
  checkedAt: number;
  dataAt?: number | null;
  detail?: string;
};

export type Agent = { name: string; note?: string; workObservable: boolean };

export type Snapshot = {
  generatedAt: number;
  agents: Agent[];
  sources: Source[];
  items: Item[];
};

export type Collected = { sources: Source[]; items: Item[]; agents?: string[] };
