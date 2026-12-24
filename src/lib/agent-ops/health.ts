// Pure health rules, shared by every automation source and the page.
import type { Health, Item, Source } from "./types.ts";

const MINUTE = 60_000;
const SLACK = 2 * MINUTE; // schedulers normally fire a little after the slot

export type HealthInput = {
  now: number;
  enabled: boolean | null; // null = can't tell
  running?: boolean;
  serviceDown?: string; // why a required service or process counts as down
  alwaysOn?: boolean; // a daemon: being up is its success
  up?: boolean;
  lastResult?: "success" | "failure" | null;
  lastRunAt?: number | null;
  nextRunAt?: number | null;
  intervalMs?: number | null;
  graceMs?: number | null;
  stale?: boolean;
  degraded?: string;
};

/** Half the period, between 2 minutes and 2 hours (Hermes' catch-up window); 1 hour if the period is unknown. */
export function graceFor(intervalMs?: number | null): number {
  if (!intervalMs) return 60 * MINUTE;
  return Math.min(Math.max(intervalMs / 2, 2 * MINUTE), 120 * MINUTE);
}

export function classify(i: HealthInput): { health: Health; reasons: string[] } {
  const is = (health: Health, ...reasons: string[]) => ({ health, reasons });
  if (i.enabled === false) return is("disabled", "Turned off");
  if (i.serviceDown) return is("failing", i.serviceDown);
  if (i.running) return i.stale ? is("warning", "Stale source: reported running, can't confirm") : is("running", "Run in progress");
  if (i.lastResult === "failure") return is("failing", "Last run failed", ...(i.stale ? ["Stale source data"] : []));
  if (i.stale) return is("warning", "Stale source data");
  if (i.enabled === null) return is("unknown", "Can't tell whether it is enabled");
  if (i.alwaysOn) return i.up ? (i.degraded ? is("warning", i.degraded) : is("healthy", "Process is running")) : is("unknown", "No process telemetry");

  const grace = i.graceMs ?? graceFor(i.intervalMs);
  const due = i.nextRunAt ?? (i.lastRunAt && i.intervalMs ? i.lastRunAt + i.intervalMs : null);
  if (due && i.now - due > SLACK) {
    return i.now - due > grace ? is("failing", "Missed its scheduled run") : is("warning", "Overdue, within grace window");
  }
  if (!i.lastResult || !i.lastRunAt) return is("unknown", "No record of a finished run");
  if (i.degraded) return is("warning", i.degraded);
  if (!due) return is("unknown", "No schedule to check the last run against");
  return is("healthy", "Last run succeeded on schedule");
}

const SEVERITY: Record<Health, number> = { failing: 0, warning: 1, running: 2, unknown: 3, healthy: 4, disabled: 5 };
export const recency = (i: Item) => i.lastRunAt ?? i.updatedAt ?? i.startedAt ?? 0;
export const bySeverity = (a: Item, b: Item) => SEVERITY[a.health] - SEVERITY[b.health] || recency(b) - recency(a);

/** Failing and warning items, except identical duplicate copies, which are only flagged. */
export function needsAttention(items: Item[]): Item[] {
  return items
    .filter(i => i.health === "failing" || (i.health === "warning" && !(i.kind === "skill" && !i.drifted && i.parse === "ok")))
    .sort(bySeverity);
}

export const brokenSources = (sources: Source[]) => sources.filter(s => s.state === "error" || s.state === "stale");

export function summarize(agents: number, items: Item[]) {
  const count = (test: (i: Item) => boolean) => items.filter(test).length;
  return {
    agents,
    skills: count(i => i.kind === "skill"),
    automations: count(i => i.kind === "automation"),
    running: count(i => i.health === "running"),
    failing: count(i => i.health === "failing"),
    overdue: count(i => i.reasons.some(r => /overdue|missed|stale/i.test(r))),
    disabled: count(i => i.health === "disabled"),
    unknown: count(i => i.health === "unknown"),
  };
}
