import { getAppCards, setAppStatus } from "./apps.ts";
import { loadConfig } from "./config.ts";
import { createPage, hasNotion, type NotionPage, queryDataSource, read, updatePage, write } from "./notion.ts";
import { sampleBoard } from "./board-sample.ts";
import { isRunning } from "./run-state.ts";
import type { AppConfig } from "./types.ts";
import { AREAS, COLUMNS, NOTION_HEX, type Board, type Card, type Column, type NewCard, type NewProject, type Project } from "./board-shared.ts";

// One Kanban for Notion tasks, Apps-sheet applications and agent cards. Each source stays its own source of
// truth: this module maps its statuses onto the shared columns, and maps a move back to a status.

export { AREAS, COLUMNS, NOTION_HEX } from "./board-shared.ts";
export type { Area, Board, Card, Column, NewCard, Project } from "./board-shared.ts";

// Task status ⇄ column. "Running" and "Needs review" belong to agent runs.
const STATUS_TO_COLUMN: Record<string, Column> = {
  "To-Do's": "backlog", "This week": "week", "In progress": "doing", Running: "doing", Waiting: "waiting", "Needs review": "waiting", Done: "done",
};
const COLUMN_TO_STATUS: Record<Column, string> = { backlog: "To-Do's", week: "This week", doing: "In progress", waiting: "Waiting", done: "Done" };

const P = { name: "Name", status: "Status", area: "Project", project: "Linked project", agent: "Agent", request: "Request", result: "Result", completed: "Completed" };

const INTERRUPTED = "Run interrupted: the Command Center restarted while this was running. Press Run again.";

function taskCard(p: NotionPage, projects: Map<string, Project>): Card {
  let status = read.status(p, P.status) || "To-Do's";
  // "Running" in Notion but not running in this process: a restart killed the run. Show it as Waiting
  // (getBoard writes that back to Notion) instead of leaving it on Running forever.
  const interrupted = status === "Running" && !isRunning(p.id);
  if (interrupted) status = "Waiting";
  const projectId = read.relation(p, P.project)[0] ?? null;
  const agent = read.select(p, P.agent) as Card["agent"] | null;
  const title = read.title(p, P.name);
  const [first, ...rest] = (title || "(untitled)").split("\n");
  return {
    id: p.id, source: agent ? "agent" : "task", title: first, subtitle: rest.join(" · ") || undefined,
    column: STATUS_TO_COLUMN[status] ?? "backlog", status,
    area: read.select(p, P.area) ?? (projectId ? projects.get(projectId)?.area ?? null : null),
    projectId, url: p.url,
    agent: agent ?? undefined, request: read.text(p, P.request) || undefined, result: interrupted ? INTERRUPTED : read.text(p, P.result) || undefined,
    meta: status === "Running" ? "Agent running…" : status === "Needs review" ? "Agent finished · review the result"
      : interrupted ? "Run interrupted · press Run again" : undefined,
    sort: -Date.parse(p.last_edited_time),
  };
}

function projectFrom(p: NotionPage): Project {
  return {
    id: p.id, name: read.title(p, "Name") || "(untitled)", area: read.select(p, "Area"),
    color: NOTION_HEX[(read.select(p, "Color") || "gray").toLowerCase()] ?? NOTION_HEX.gray,
    active: read.checkbox(p, "Active"), link: read.url(p, "Link"), url: p.url,
  };
}

export async function createProject(input: NewProject): Promise<Project> {
  const name = typeof input?.name === "string" ? input.name.trim() : "";
  if (!name) throw new Error("A project needs a name");
  const area = input.area ?? null;
  if (area !== null && !AREAS.some(a => a.name === area)) throw new Error("Pick a board area or leave it blank");

  const board = loadConfig().board;
  if (!board) throw new Error("No board section in config/command-center.json");
  if (!hasNotion()) return sampleBoard.addProject({ name, area });

  const page = await createPage(board.notion.projects, {
    Name: write.title(name),
    Active: { checkbox: true },
    ...(area ? { Area: write.select(area) } : {}),
  });
  return projectFrom(page);
}

export async function getBoard(): Promise<Board> {
  const config = loadConfig();
  const b = config.board;
  if (!b) throw new Error("No board section in config/command-center.json");
  if (!hasNotion()) return sampleBoard();

  const doneDays = b.doneDays ?? 7;
  const since = new Date(Date.now() - doneDays * 86_400_000).toISOString();
  const [projectPages, taskPages] = await Promise.all([
    queryDataSource(b.notion.projects),
    queryDataSource(b.notion.tasks, {
      or: [
        { property: P.status, status: { does_not_equal: "Done" } },
        { timestamp: "last_edited_time", last_edited_time: { on_or_after: since } },
      ],
    }),
  ]);
  const projects = projectPages.map(projectFrom);
  const byId = new Map(projects.map(p => [p.id, p]));
  const cards = taskPages.map(p => taskCard(p, byId));
  for (const p of taskPages) {
    if (read.status(p, P.status) === "Running" && !isRunning(p.id)) {
      updatePage(p.id, { [P.status]: write.status("Waiting"), [P.result]: write.text(INTERRUPTED) }).catch(() => {});
    }
  }

  const warnings: string[] = [];
  try { cards.push(...(await getAppCards(config))); }
  catch (e) { warnings.push(`Applications aren't shown: ${(e as Error).message}.`); }

  return { source: "notion", columns: COLUMNS, areas: AREAS, projects, cards, warnings, fetchedAt: Date.now() };
}

/** Moves a card to a column (tasks, agent cards) or sets an application's status. */
export async function moveCard(id: string, column: Column | null, appStatus?: string): Promise<void> {
  const config = loadConfig();
  if (id.startsWith("app:")) {
    if (!appStatus) throw new Error("Pick a status for an application");
    if (!hasNotion()) return sampleBoard.setApp(id, appStatus);
    return setAppStatus(config, Number(id.slice(4)), appStatus);
  }
  if (!column) throw new Error("No column");
  if (!hasNotion()) return sampleBoard.move(id, column);
  const status = COLUMN_TO_STATUS[column];
  await updatePage(id, {
    [P.status]: write.status(status),
    ...(column === "done" ? { [P.completed]: write.date(new Date().toISOString().slice(0, 10)) } : {}),
  });
}


export async function createCard(input: NewCard): Promise<void> {
  const config: AppConfig = loadConfig();
  const title = input.title.trim();
  if (!title) throw new Error("A card needs a title");
  const column = input.column ?? "backlog";
  if (!hasNotion()) return sampleBoard.add({ ...input, title, column });
  const props: Record<string, unknown> = { [P.name]: write.title(title), [P.status]: write.status(COLUMN_TO_STATUS[column]) };
  if (input.area) props[P.area] = write.select(input.area);
  if (input.projectId) props[P.project] = write.relation([input.projectId]);
  if (input.agent) props[P.agent] = write.select(input.agent);
  if (input.request) props[P.request] = write.text(input.request);
  await createPage(config.board!.notion.tasks, props);
}

/** Used by the agent runner: status + result text on an agent card. */
export async function setAgentState(id: string, status: "Running" | "Needs review" | "Waiting", result?: string): Promise<void> {
  if (!hasNotion()) return sampleBoard.agent(id, status, result);
  await updatePage(id, { [P.status]: write.status(status), ...(result !== undefined ? { [P.result]: write.text(result) } : {}) });
}

/** One agent card, for the runner. */
export async function getAgentCard(id: string): Promise<Card> {
  const board = await getBoard();
  const card = board.cards.find(c => c.id === id);
  if (!card || card.source !== "agent" || !card.agent) throw new Error("Not an agent card");
  return card;
}
