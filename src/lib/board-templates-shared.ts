import type { AgentName, Column, Priority } from "./board-shared.ts";

type CardFields = {
  title: string;
  area?: string;
  projectId?: string;
  agent?: AgentName;
  request?: string;
  column?: Column;
  priority?: Priority;
};

export type CardTemplate = CardFields & { id: string; name: string; builtin?: boolean };

export const RECURRENCE_FREQUENCIES = ["daily", "weekdays", "weekly", "biweekly", "monthly"] as const;
export type RecurrenceFrequency = (typeof RECURRENCE_FREQUENCIES)[number];

type Recurrence = {
  frequency: RecurrenceFrequency;
  dayOfWeek?: number;
  dayOfMonth?: number;
  time?: string;
};

export type RecurringCard = CardFields & Recurrence & {
  id: string;
  column: Column;
  enabled: boolean;
  nextRunAt: string;
  lastRunAt?: string | null;
  lastCardId?: string | null;
};

export const BUILTIN_TEMPLATES: CardTemplate[] = [
  { id: "bug-fix", builtin: true, name: "Bug fix", title: "Fix: ", column: "backlog", priority: "High", agent: "Claude Code", request: "Describe the issue, expected behavior, and how to reproduce it." },
  { id: "feature-spec", builtin: true, name: "Feature spec", title: "Spec: ", column: "backlog", priority: "Medium", agent: "Claude Code", request: "Outline the problem, proposed solution, scope, and acceptance criteria." },
  { id: "agent-research", builtin: true, name: "Agent research", title: "Research: ", column: "backlog", agent: "Linus", request: "Compare the options, cite sources, and recommend a next step." },
  { id: "weekly-review", builtin: true, name: "Weekly review", title: "Weekly review", column: "week" },
];

export const RECURRENCE_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export const DEFAULT_RECURRENCE_TIME = "09:00";

export function computeNextRunAt(rule: Recurrence, from = new Date()): string {
  const [hour, minute] = (rule.time ?? DEFAULT_RECURRENCE_TIME).split(":").map(Number);
  const next = new Date(from);
  const setTime = () => next.setHours(hour, minute, 0, 0);
  const addDays = (n: number) => { next.setDate(next.getDate() + n); setTime(); };
  setTime();
  if (rule.frequency === "monthly") {
    const setDay = () => {
      const last = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
      next.setDate(Math.min(rule.dayOfMonth ?? 1, last));
      setTime();
    };
    setDay();
    if (next <= from) {
      next.setDate(1);
      next.setMonth(next.getMonth() + 1);
      setDay();
    }
  } else if (rule.frequency === "weekly" || rule.frequency === "biweekly") {
    const offset = ((rule.dayOfWeek ?? 1) - next.getDay() + 7) % 7;
    addDays(offset || (next > from ? 0 : rule.frequency === "biweekly" ? 14 : 7));
  } else {
    if (next <= from) addDays(1);
    if (rule.frequency === "weekdays") {
      if (next.getDay() === 6) addDays(2);
      else if (next.getDay() === 0) addDays(1);
    }
  }
  return next.toISOString();
}

export function recurrenceLabel(rule: Recurrence): string {
  const [hour, minute] = (rule.time ?? DEFAULT_RECURRENCE_TIME).split(":").map(Number);
  const time = `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
  const day = RECURRENCE_DAYS[rule.dayOfWeek ?? 1];
  switch (rule.frequency) {
    case "daily": return `Daily at ${time}`;
    case "weekdays": return `Weekdays at ${time}`;
    case "weekly": return `Every ${day} at ${time}`;
    case "biweekly": return `Every 2 weeks on ${day} at ${time}`;
    case "monthly": return `Monthly on day ${rule.dayOfMonth ?? 1} at ${time}`;
  }
}
