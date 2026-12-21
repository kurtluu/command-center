// Board types and constants shared by the server modules and the page (no server imports here).

import type { GithubPullState } from "./github-pr.ts";
import type { CycleDates, CycleVelocity } from "./cycles.ts";

export const COLUMNS = [
  { id: "backlog", name: "Backlog" },
  { id: "week", name: "This week" },
  { id: "doing", name: "In progress" },
  { id: "waiting", name: "Waiting / Needs review" },
  { id: "done", name: "Done" },
] as const;
export type Column = (typeof COLUMNS)[number]["id"];

export const ROUTABLE_AGENTS = ["Claude Code", "Antigravity", "Aifred", "Linus"] as const;
export type RoutableAgentName = (typeof ROUTABLE_AGENTS)[number];

export const AIFRED_JR = "Aifred Jr (Orca)";
export const AGENTS = ["Auto", ...ROUTABLE_AGENTS, AIFRED_JR] as const;
export type AgentName = (typeof AGENTS)[number];
export type AgentModels = Partial<Record<RoutableAgentName, string>>;

export function boardAgentOptions(models?: AgentModels) {
  return AGENTS.map(value => {
    if (value === "Auto" || value === AIFRED_JR) return { value, label: value };
    const model = models?.[value] ?? (value === "Linus" ? "Linus Fusion" : undefined);
    return { value, label: `${value} · ${(typeof model === "string" && model.trim()) || "Model not set"}` };
  });
}

export const normalizeAgent = <T extends string | null | undefined>(agent: T) =>
  agent === "Emmy" ? "Linus" as const : agent === "Hermes" ? "Aifred" as const : agent;

export const isLinusWebhookAgent = (agent: string | null | undefined): boolean =>
  agent === "Linus" || agent === "Auto";

const ROUTABLE_AGENT_ALIASES: Record<string, RoutableAgentName> = {
  claude: "Claude Code",
  "claude code": "Claude Code",
  antigravity: "Antigravity",
  aifred: "Aifred",
  hermes: "Aifred",
  linus: "Linus",
};

export function resolveRoutableAgent(input: unknown): RoutableAgentName | null {
  if (typeof input !== "string") return null;
  return ROUTABLE_AGENT_ALIASES[input.trim().toLowerCase()] ?? null;
}

export const PRIORITIES = ["High", "Medium", "Low"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const ESTIMATES = [1, 2, 3, 5, 8, 13] as const;
export type EstimatePreset = (typeof ESTIMATES)[number];

export function isEstimate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 100 && Math.round(value * 2) === value * 2;
}

export function formatEstimate(points: number): string {
  return `${points} ${points === 1 ? "pt" : "pts"}`;
}

export type CardActivity = {
  id: string;
  at: string;
} & (
  | { kind: "comment"; text: string }
  | { kind: "status"; from: string; to: string; reason?: "dispatched" }
  | { kind: "result"; text: string; file?: string }
);

export const COMMENT_LIMIT = 4000;

export type NotificationActivity = Pick<CardActivity, "id" | "at"> & { kind: "comment" | "agent-finished" };

export type CardImage = { id: string; url: string; name: string; createdAt?: string };

export const IMAGE_MAX_BYTES = 20 * 1024 * 1024;
const imageTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml", "image/heic", "image/bmp"]);

export function imageFileError(size: number, type: string): string | null {
  if (!size) return "The image is empty";
  if (!imageTypes.has(type)) return "Choose a PNG, JPEG, GIF, WebP, SVG, HEIC, or BMP image";
  if (size > IMAGE_MAX_BYTES) return "Images can be at most 20 MB each";
  return null;
}

export function isContextUrl(s: unknown): s is string {
  return typeof s === "string" && /^https?:\/\//i.test(s.trim()) && URL.canParse(s);
}

export type CardLinkKind = "blocks" | "blocked_by" | "duplicate";
export type CardLinks = { blocks?: string[]; blockedBy?: string[]; duplicates?: string[] };

export type Card = CycleDates & {
  links?: CardLinks;
  id: string; // Notion page id, or "app:<stable id>"
  source: "task" | "agent" | "app";
  title: string;
  subtitle?: string;
  fullTitle?: string;
  column: Column;
  status: string; // the source's own status text
  area: string | null;
  projectId: string | null;
  parentId?: string;
  meta?: string;
  notes?: string;
  url?: string; // open in Notion
  contextUrl?: string;
  pullRequest?: { url: string; number: string; state?: GithubPullState };
  notificationActivity?: NotificationActivity[];
  agent?: AgentName;
  canCancelRun?: boolean;
  request?: string;
  result?: string;
  priority?: Priority;
  estimate?: number;
  due?: string; // YYYY-MM-DD
  start?: string; // YYYY-MM-DD or YYYY-MM-DDTHH:mm, wall time in the board's time zone
  end?: string; // same form as start
  sort: number; // lower first within a column
};

export const normalizeCardId = (id: string) => id.replaceAll("-", "").toLowerCase();

export function findCardById(id: string, cardsById: Map<string, Card>): Card | undefined {
  const key = normalizeCardId(id);
  return cardsById.get(id) ?? cardsById.get(key) ??
    [...cardsById.values()].find(card => normalizeCardId(card.id) === key);
}

export function activeBlockers(card: Card, cardsById: Map<string, Card>): Card[] {
  return (card.links?.blockedBy ?? []).flatMap(id => {
    const blocker = findCardById(id, cardsById);
    return blocker && blocker.column !== "done" ? [blocker] : [];
  });
}

export function isCardBlocked(card: Card, cardsById: Map<string, Card>): boolean {
  return activeBlockers(card, cardsById).length > 0;
}

export type Project = { id: string; name: string; area: string | null; color: string; active: boolean; link: string | null; url: string };
export type Area = { name: string; color: string };

export type Board = {
  source: "notion" | "sample";
  columns: typeof COLUMNS;
  weekLabel: string;
  timezone: string;
  velocity: CycleVelocity[];
  areas: Area[];
  projects: Project[];
  agentOptions: ReturnType<typeof boardAgentOptions>;
  aifredJrRunEnabled?: boolean;
  cards: Card[];
  warnings: string[]; // a source that couldn't be read, shown on the page
  fetchedAt: number;
};

// Notion's named colors, tuned to read on the dark glass and the light theme alike.
export const NOTION_HEX: Record<string, string> = {
  blue: "#5b9cf6", purple: "#a879e6", orange: "#f0954a", green: "#4fbf7a", pink: "#e46fae",
  red: "#e5584f", yellow: "#e2be3c", brown: "#b58763", gray: "#8f96a3", default: "#8f96a3",
};
export const PROJECT_COLORS = Object.keys(NOTION_HEX).filter(color => color !== "default");
// Area colors match the Project select in To-Do's Kanban.
export const AREAS: Area[] = [
  { name: "Job Search", color: NOTION_HEX.blue },
  { name: "Portfolio", color: NOTION_HEX.green },
  { name: "Side Projects", color: NOTION_HEX.orange },
  { name: "Vault / AI", color: NOTION_HEX.purple },
  { name: "Personal", color: NOTION_HEX.gray },
];

export type NewCard = {
  title: string; area?: string | null; projectId?: string | null; parentId?: string | null; agent?: Card["agent"] | null; request?: string; column?: Column;
  priority?: Priority | null; estimate?: number | null; due?: string | null;
  start?: string | null; end?: string | null;
};
export type SubCardDraft = {
  title: string;
  agent?: Card["agent"] | null;
  request?: string;
  column?: Column;
};
export type NewProject = { name: string; area?: string | null };
export type CardEdits = Partial<Omit<NewCard, "column" | "parentId">>;

export function isDueDate(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

/** A schedule point: a real date, optionally with a 24h HH:mm time. */
export function isScheduleTime(s: unknown): s is string {
  if (typeof s !== "string") return false;
  const m = /^(\d{4}-\d{2}-\d{2})(?:T([01]\d|2[0-3]):[0-5]\d)?$/.exec(s);
  return Boolean(m && isDueDate(m[1]));
}

/** Why a start/end pair can't be saved, or null when it can. */
export function scheduleError(start: unknown, end: unknown): string | null {
  if (start != null && !isScheduleTime(start)) return "Start must be a date, optionally with a time";
  if (end != null && !isScheduleTime(end)) return "End must be a date, optionally with a time";
  if (end != null && start == null) return "Give a start before an end";
  if (typeof start === "string" && typeof end === "string") {
    if (start.includes("T") !== end.includes("T")) return "Give both start and end a time, or neither";
    if (end < start) return "End can't be before start";
  }
  return null;
}

const shortDay = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
function clock(hm: string) {
  const [h, m] = hm.split(":").map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
}
const point = (s: string) => (s.includes("T") ? `${shortDay(s)} ${clock(s.slice(11, 16))}` : shortDay(s));

/** A card's start and end, e.g. "12/16 9 AM – 11:30 AM", "12/16 – 12/18" or "Starts 12/16 9 AM". */
export function scheduleLabel(start?: string, end?: string): string | null {
  if (!start) return null;
  if (!end || end === start) return end ? point(start) : `Starts ${point(start)}`;
  if (start.includes("T") && start.slice(0, 10) === end.slice(0, 10)) return `${point(start)} – ${clock(end.slice(11, 16))}`;
  return `${point(start)} – ${point(end)}`;
}

const priorityRank = (c: Card) => (c.priority ? PRIORITIES.indexOf(c.priority) : PRIORITIES.length);
/** This week's order: highest priority first, then the earliest due date, then the earliest start, then the most recently changed. */
export function compareWeekCards(a: Card, b: Card) {
  return priorityRank(a) - priorityRank(b) || (a.due ?? "9999-12-31").localeCompare(b.due ?? "9999-12-31") ||
    (a.start ?? "9999-12-31").localeCompare(b.start ?? "9999-12-31") || a.sort - b.sort;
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
