// Board types and constants shared by the server modules and the page (no server imports here).

export const COLUMNS = [
  { id: "backlog", name: "Backlog" },
  { id: "week", name: "This week" },
  { id: "doing", name: "In progress" },
  { id: "waiting", name: "Waiting / Needs review" },
  { id: "done", name: "Done" },
] as const;
export type Column = (typeof COLUMNS)[number]["id"];

export const AGENTS = ["Claude Code", "Antigravity", "Hermes", "Emmy"] as const;
export type AgentName = (typeof AGENTS)[number];

export const PRIORITIES = ["High", "Medium", "Low"] as const;
export type Priority = (typeof PRIORITIES)[number];

export type CardActivity = {
  id: string;
  at: string;
} & (
  | { kind: "comment"; text: string }
  | { kind: "status"; from: string; to: string }
  | { kind: "result"; text: string; file?: string }
);

export const COMMENT_LIMIT = 4000;

export type Card = {
  id: string; // Notion page id, or "app:<stable id>"
  source: "task" | "agent" | "app";
  title: string;
  subtitle?: string;
  fullTitle?: string;
  column: Column;
  status: string; // the source's own status text
  area: string | null;
  projectId: string | null;
  meta?: string;
  notes?: string;
  url?: string; // open in Notion
  agent?: AgentName;
  request?: string;
  result?: string;
  priority?: Priority;
  due?: string; // YYYY-MM-DD
  sort: number; // lower first within a column
};

export type Project = { id: string; name: string; area: string | null; color: string; active: boolean; link: string | null; url: string };
export type Area = { name: string; color: string };

export type Board = {
  source: "notion" | "sample";
  columns: typeof COLUMNS;
  weekLabel: string;
  areas: Area[];
  projects: Project[];
  cards: Card[];
  warnings: string[]; // a source that couldn't be read, shown on the page
  fetchedAt: number;
};

// Notion's named colors, tuned to read on the dark glass and the light theme alike.
export const NOTION_HEX: Record<string, string> = {
  blue: "#5b9cf6", purple: "#a879e6", orange: "#f0954a", green: "#4fbf7a", pink: "#e46fae",
  red: "#e5584f", yellow: "#e2be3c", brown: "#b58763", gray: "#8f96a3", default: "#8f96a3",
};
// Area colors match the Project select in To-Do's Kanban.
export const AREAS: Area[] = [
  { name: "Job Search", color: NOTION_HEX.blue },
  { name: "Portfolio", color: NOTION_HEX.green },
  { name: "Side Projects", color: NOTION_HEX.orange },
  { name: "Vault / AI", color: NOTION_HEX.purple },
  { name: "Personal", color: NOTION_HEX.gray },
];

export type NewCard = {
  title: string; area?: string | null; projectId?: string | null; agent?: Card["agent"] | null; request?: string; column?: Column;
  priority?: Priority | null; due?: string | null;
};
export type CardEdits = Partial<Omit<NewCard, "column">>;

export function isDueDate(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

const priorityRank = (c: Card) => (c.priority ? PRIORITIES.indexOf(c.priority) : PRIORITIES.length);
/** This week's order: highest priority first, then the earliest due date, then the most recently changed. */
export function compareWeekCards(a: Card, b: Card) {
  return priorityRank(a) - priorityRank(b) || (a.due ?? "9999-12-31").localeCompare(b.due ?? "9999-12-31") || a.sort - b.sort;
}

/** Today as YYYY-MM-DD in the browser's (or server's) local time. */
export function localDate(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function cardTitle(fullTitle: string) {
  const [title, ...rest] = fullTitle.split("\n");
  return { title, subtitle: rest.join(" · ") || undefined, fullTitle: rest.length ? fullTitle : undefined };
}

/** Status options offered on application cards, in pipeline order. */
export const APP_STATUSES = ["Pending", "Recruiter Screen", "HM Interview", "Final Round", "Offer", "Rejected", "Withdrew"];
