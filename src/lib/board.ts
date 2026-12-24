import { createHash, randomUUID } from "node:crypto";
import { aifredJrRunEnabled } from "./aifred-jr.ts";
import { appDoneSince, getAppActivityId, getAppCards, setAppStatus } from "./apps.ts";
import { notificationActivity } from "./board-notifications.ts";
import { loadConfig } from "./config.ts";
import { claimAutoRun, clearParentIdReferences, correctTransitionTime, deleteActivityComment, hasAutoRunClaim, readActivity, readContextUrl, readEstimate, readParentId, recordActivity, recordTransition, writeContextUrl, writeEstimate, writeParentId } from "./board-activity.ts";
import { addCardLink, clearCardLinks, readAllCardLinks, readCardLinks, removeCardLink } from "./board-links.ts";
import { COLUMN_TO_STATUS, INTERRUPTED, STATUS_TO_COLUMN, TASK_PROPERTIES as P, taskCardFields, taskDue, taskEstimate, taskPriority, taskStatus } from "./board-notion.ts";
import { cycleHistorySince, cycleVelocity } from "./cycles.ts";
import { displayDispatchResult, emmyPrMarker } from "./emmy-pr.ts";
import { findGithubPullByMarker, getBoardPullState, githubPullPath, isGithubPullMerged } from "./github-pr.ts";
import { createPage, deleteBlock, getPage, hasNotion, listImageBlocks, type NotionPage, queryDataSource, read, selectOptions, trashPage, updatePage, uploadImageBlock, write } from "./notion.ts";
import { sampleBoard } from "./board-sample.ts";
import { buildRoadmap, type RoadmapCard } from "./roadmap.ts";
import { cancellable, isRunning } from "./run-state.ts";
import { localParts, parseIsoDate, weekRangeLabel, zonedToUtc } from "./time.ts";
import type { AppConfig } from "./types.ts";
import { activeBlockers, AGENTS, AREAS, boardAgentOptions, compareWeekCards, COLUMNS, COMMENT_LIMIT, imageFileError, isContextUrl, isDueDate, isEstimate, isLinusWebhookAgent, normalizeAgent, normalizeCardId, NOTION_HEX, PRIORITIES, PROJECT_COLORS, scheduleError, type Board, type Card, type CardActivity, type CardEdits, type CardLinkKind, type Column, type NewCard, type NewProject, type Project, type RoutableAgentName, type SubCardDraft } from "./board-shared.ts";
import { loopFinished, loopStarted, registerLoop } from "./loop-status.ts";

// One Kanban for Notion tasks, Apps-sheet applications and agent cards. Each source stays its own source of
// truth: this module maps its statuses onto the shared columns, and maps a move back to a status.

export { AREAS, COLUMNS, NOTION_HEX } from "./board-shared.ts";
export type { Area, Board, Card, CardEdits, Column, NewCard, Priority, Project, SubCardDraft } from "./board-shared.ts";

const OPTIONAL_CARD_PROPERTIES = [P.priority, P.estimate, P.due, P.schedule, P.contextUrl, P.parent, P.completed];

const taskActivityKey = normalizeCardId;
const sampleStatus = (card: Card) => card.status === card.column ? COLUMN_TO_STATUS[card.column] : card.status;

const g = globalThis as typeof globalThis & { __ccStatusWrites?: Map<string, Promise<void>>; __ccPrMergeLoop?: boolean };
const statusWrites = (g.__ccStatusWrites ??= new Map());

async function writeStatusInOrder(id: string, writeStatus: () => Promise<void>) {
  const write = (statusWrites.get(id) ?? Promise.resolve()).catch(() => {}).then(writeStatus);
  statusWrites.set(id, write);
  try { await write; }
  finally { if (statusWrites.get(id) === write) statusWrites.delete(id); }
}

function checkSchedule({ priority, estimate, due, start, end }: Pick<NewCard, "priority" | "estimate" | "due" | "start" | "end">) {
  if (priority != null && !PRIORITIES.includes(priority)) throw new Error("Pick High, Medium or Low priority");
  if (estimate != null && !isEstimate(estimate)) throw new Error("Estimate must be a positive number up to 100");
  if (due != null && !isDueDate(due)) throw new Error("Due date must be YYYY-MM-DD");
  const err = scheduleError(start, end);
  if (err) throw new Error(err);
}

const pad = (n: number) => String(n).padStart(2, "0");
/** A Notion date as the card keeps it: YYYY-MM-DD, or YYYY-MM-DDTHH:mm wall time in the board's zone. */
function wallTime(iso: string | null | undefined, zone: string | null, tz: string): string | undefined {
  if (!iso) return undefined;
  if (iso.length === 10) return iso;
  const hasOffset = /(Z|[+-]\d{2}:\d{2})$/.test(iso);
  if (!hasOffset && (!zone || zone === tz)) return iso.slice(0, 16);
  const day = parseIsoDate(iso.slice(0, 10));
  const ms = hasOffset ? Date.parse(iso) : day ? zonedToUtc(day, zone!, Number(iso.slice(11, 13)), Number(iso.slice(14, 16))) : NaN;
  if (Number.isNaN(ms)) return undefined;
  const p = localParts(ms, tz);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

function scheduleOf(p: NotionPage, tz: string): Pick<Card, "start" | "end"> {
  const range = read.dateRange(p, P.schedule);
  const start = wallTime(range?.start, range?.time_zone ?? null, tz);
  return { start, end: start ? wallTime(range?.end, range?.time_zone ?? null, tz) : undefined };
}

const notionTime = (s: string | null) => (s?.includes("T") ? `${s}:00` : s);
const writeSchedule = (start: string | null, end: string | null, tz: string) =>
  write.dateRange(notionTime(start), start ? notionTime(end) : null, start?.includes("T") ? tz : null);

function taskContextUrl(page: NotionPage): string | undefined {
  const url = read.url(page, P.contextUrl);
  return P.contextUrl in page.properties
    ? (isContextUrl(url) ? url : undefined)
    : readContextUrl(taskActivityKey(page.id), false);
}

function taskParentId(page: NotionPage): string | undefined {
  const parentId = read.relation(page, P.parent)[0];
  return P.parent in page.properties
    ? (parentId || undefined)
    : readParentId(taskActivityKey(page.id), false);
}

function taskEstimateValue(page: NotionPage): number | undefined {
  return P.estimate in page.properties
    ? taskEstimate(page)
    : readEstimate(taskActivityKey(page.id), false);
}

function taskCompletedAt(page: NotionPage): string | undefined {
  const range = read.dateRange(page, P.completed);
  const date = range?.start;
  if (!date) return undefined;
  if (date.length !== 10) {
    if (!range.time_zone || /(Z|[+-]\d{2}:\d{2})$/.test(date)) return date;
    const day = isDueDate(date.slice(0, 10)) ? parseIsoDate(date.slice(0, 10)) : null;
    const wall = Date.parse(`${date}Z`);
    if (!day || !Number.isFinite(wall)) return undefined;
    const clock = new Date(wall);
    const minute = zonedToUtc(day, range.time_zone, clock.getUTCHours(), clock.getUTCMinutes());
    return new Date(minute + clock.getUTCSeconds() * 1000 + clock.getUTCMilliseconds()).toISOString();
  }
  try {
    const transition = readActivity(taskActivityKey(page.id), false).find(entry => entry.kind === "status");
    if (transition?.kind === "status" && transition.to === "Done" && transition.at.slice(0, 10) === date) return transition.at;
  } catch {
    // A missing or unreadable activity log should not hide the Notion completion date.
  }
  return date;
}
function taskCard(p: NotionPage, projects: Map<string, Project>, tz: string): Card {
  const { interrupted, lastEditedAt, ...card } = taskCardFields(p);
  const interruptedWhileRunning = interrupted && taskStatus(p) === "Running";
  const { status } = card;
  const projectId = read.relation(p, P.project)[0] ?? null;
  const parentId = taskParentId(p);
  const estimate = taskEstimateValue(p);
  const agent = normalizeAgent(read.select(p, P.agent)) as Card["agent"] | null;
  return {
    ...card, source: agent ? "agent" : "task",
    createdAt: p.created_time,
    completedAt: card.column === "done" ? taskCompletedAt(p) : undefined,
    area: read.select(p, P.area) ?? (projectId ? projects.get(projectId)?.area ?? null : null),
    projectId, ...(parentId ? { parentId } : {}), ...(estimate !== undefined ? { estimate } : {}), url: p.url,
    contextUrl: taskContextUrl(p),
    agent: agent ?? undefined, request: read.text(p, P.request) || undefined, result: interruptedWhileRunning ? INTERRUPTED : displayDispatchResult(read.text(p, P.result)) || undefined,
    ...(cancellable.has(p.id) ? { canCancelRun: true } : {}),
    meta: status === "Running" ? "Agent running…" : status === "Needs review" ? "Agent finished · review the result"
      : interruptedWhileRunning ? "Run interrupted · press Run again" : undefined,
    ...scheduleOf(p, tz),
    sort: -lastEditedAt,
  };
}

function projectFrom(p: NotionPage): Project {
  return {
    id: p.id, name: read.title(p, "Name") || "(untitled)", area: read.select(p, "Area"),
    color: NOTION_HEX[(read.select(p, "Color") || "gray").toLowerCase()] ?? NOTION_HEX.gray,
    active: read.checkbox(p, "Active"), link: read.url(p, "Link"), url: p.url,
  };
}

export async function getRoadmap() {
  if (!hasNotion()) {
    const { projects, cards } = sampleBoard();
    return { ...buildRoadmap(projects, cards), source: "sample" as const };
  }

  const { board, timezone } = loadConfig();
  if (!board) throw new Error("No board section in config/command-center.json");
  const [projectPages, taskPages] = await Promise.all([
    queryDataSource(board.notion.projects, undefined, undefined, { maxRows: Infinity }),
    queryDataSource(board.notion.tasks, { property: P.project, relation: { is_not_empty: true } }, undefined, { maxRows: Infinity }),
  ]);
  const cards = taskPages.map((page): RoadmapCard => {
    const { id, title, column, due } = taskCardFields(page, { inProcess: false });
    return { id, title, column, due, projectId: read.relation(page, P.project)[0] ?? null, ...scheduleOf(page, timezone) };
  });
  return { ...buildRoadmap(projectPages.map(projectFrom), cards), source: "notion" as const };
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
  if (!page) throw new Error("Notion did not return the new project");
  return projectFrom(page);
}

async function getProjectPage(id: string, projects: string) {
  const page = await getPage(id);
  if (page.parent.data_source_id?.replaceAll("-", "") !== projects.replaceAll("-", "")) throw new Error("Not a board project");
  return page;
}

export async function updateProjectColor(id: unknown, color: unknown): Promise<Project> {
  if (typeof id !== "string" || !id.trim()) throw new Error("No project id");
  if (typeof color !== "string" || !PROJECT_COLORS.includes(color)) throw new Error("Pick a project color");
  const projectId = id.trim();
  if (!hasNotion()) return sampleBoard.updateProjectColor(projectId, NOTION_HEX[color]);

  const projects = loadConfig().board?.notion.projects;
  if (!projects) throw new Error("No projects data source configured");
  const page = await getProjectPage(projectId, projects);
  const options = await selectOptions(projects, "Color");
  const option = options.find(o => o.name.toLowerCase() === color);
  const updated = await updatePage(page.id, { Color: option ? { select: { id: option.id } } : write.select(color) });
  if (!updated) throw new Error("Notion did not return the updated project");
  return projectFrom(updated);
}

export async function deleteProject(id: string): Promise<void> {
  if (typeof id !== "string" || !id.trim()) throw new Error("No project id");
  id = id.trim();
  if (!hasNotion()) return sampleBoard.removeProject(id);

  const { projects, tasks } = loadConfig().board?.notion ?? {};
  if (!projects) throw new Error("No projects data source configured");
  if (!tasks) throw new Error("No tasks data source configured");
  const page = await getProjectPage(id, projects);

  const projectArea = read.select(page, "Area");
  const linkedTasks = await queryDataSource(tasks, { property: P.project, relation: { contains: page.id } });
  for (const task of linkedTasks) {
    await updatePage(task.id, {
      [P.project]: write.relation([]),
      ...(!read.select(task, P.area) && projectArea ? { [P.area]: write.select(projectArea) } : {}),
    });
  }
  await trashPage(page.id);
}

function withNotificationActivity(cards: Card[], sample: boolean) {
  for (const card of cards) {
    const key = sample || card.source === "app" ? card.id : taskActivityKey(card.id);
    try {
      const activity = notificationActivity(readActivity(key, sample), card);
      if (activity.length) card.notificationActivity = activity;
    } catch (error) {
      console.error(`[board] Could not read notification activity for ${card.id}:`, error);
    }
  }
}

export async function getBoard({ includePullRequests = true, includeNotificationActivity = false, reconcile = true } = {}): Promise<Board> {
  const now = Date.now();
  const config = loadConfig();
  const b = config.board;
  if (!b) throw new Error("No board section in config/command-center.json");
  const { timezone } = config;
  const weekLabel = weekRangeLabel(now, timezone);
  const agentOptions = boardAgentOptions(b.agentModels);
  const runAifredJr = aifredJrRunEnabled();
  if (!hasNotion()) {
    const board = sampleBoard();
    if (includeNotificationActivity) withNotificationActivity(board.cards, true);
    return { ...board, weekLabel, timezone, agentOptions, aifredJrRunEnabled: runAifredJr, velocity: cycleVelocity(board.cards, now, timezone), fetchedAt: now };
  }

  const since = now - (b.doneDays ?? 7) * 86_400_000;
  const historySince = cycleHistorySince(now, timezone);
  const warnings: string[] = [];
  const [projectPages, taskPages, historyPages] = await Promise.all([
    queryDataSource(b.notion.projects),
    queryDataSource(b.notion.tasks, {
      or: [
        { property: P.status, status: { does_not_equal: "Done" } },
        { timestamp: "last_edited_time", last_edited_time: { on_or_after: new Date(since).toISOString() } },
      ],
    }),
    historySince < since ? queryDataSource(b.notion.tasks, {
      and: [
        { property: P.status, status: { equals: "Done" } },
        { timestamp: "last_edited_time", last_edited_time: { on_or_after: new Date(historySince).toISOString() } },
        { timestamp: "last_edited_time", last_edited_time: { before: new Date(since).toISOString() } },
      ],
    }).catch((e: Error) => {
      warnings.push(`Older task completions aren't shown in velocity: ${e.message}.`);
      return [];
    }) : [],
  ]);
  const projects = projectPages.map(projectFrom);
  const byId = new Map(projects.map(p => [p.id, p]));
  const linksById = readAllCardLinks(false);
  const cards: Card[] = taskPages.map(p => ({
    ...taskCard(p, byId, timezone), links: linksById.get(normalizeCardId(p.id)),
  }));
  const visibleIds = new Set(taskPages.map(p => p.id));
  const completed: Pick<Card, "column" | "completedAt">[] = [
    ...cards,
    ...historyPages.filter(p => !visibleIds.has(p.id) && taskStatus(p) === "Done")
      .map(p => ({ column: "done" as const, completedAt: taskCompletedAt(p) })),
  ];
  const githubToken = process.env.GITHUB_TOKEN?.trim();
  const pullRequests = includePullRequests ? Promise.all(cards.map(async (card, i) => {
    if (card.source !== "agent") return;
    const url = read.url(taskPages[i], P.pullRequest);
    const path = githubPullPath(url);
    if (!url || !path) return;
    const state = githubToken ? await getBoardPullState(path, githubToken) : undefined;
    card.pullRequest = { url, number: path.slice(path.lastIndexOf("/") + 1), state };
  })) : undefined;
  await Promise.all(taskPages.filter(p => reconcile && taskStatus(p) === "Running" && !isRunning(p.id)).map(p =>
    writeStatusInOrder(taskActivityKey(p.id), async () => {
      const page = await getPage(p.id);
      if (taskStatus(page) === "Running" && !isRunning(p.id)) {
        await updatePage(p.id, { [P.status]: write.status("Waiting"), [P.result]: write.text(INTERRUPTED) });
        recordTransition(taskActivityKey(p.id), false, "Running", "Waiting", { text: INTERRUPTED });
      }
    }).catch(() => {})
  ));

  try {
    const appSince = appDoneSince(config, now);
    const apps = await getAppCards(config, now, Math.min(appSince, historySince));
    cards.push(...apps.filter(c => c.column !== "done" || -c.sort >= appSince));
    completed.push(...apps);
  }
  catch (e) { warnings.push(`Applications aren't shown: ${(e as Error).message}.`); }
  await pullRequests;
  if (includeNotificationActivity) withNotificationActivity(cards, false);

  return { source: "notion", columns: COLUMNS, weekLabel, timezone, velocity: cycleVelocity(completed, now, timezone),
    areas: AREAS, projects, agentOptions, aifredJrRunEnabled: runAifredJr, cards, warnings, fetchedAt: now };
}

export class ActiveCardRunError extends Error {
  constructor() {
    super("Card has an active agent run; wait for it to finish");
  }
}

/** Moves a card to a column (tasks, agent cards) or sets an application's status. */
export async function moveCard(id: string, column: Column | null, appStatus?: string, at?: string): Promise<void> {
  const config = loadConfig();
  const sample = !hasNotion();
  if (id.startsWith("app:")) {
    if (typeof appStatus !== "string" || !(appStatus = appStatus.trim())) throw new Error("Pick a status for an application");
    const status = appStatus;
    return writeStatusInOrder(id, async () => {
      if (sample) {
        const card = findSampleCard(id);
        if (card.status === status) return;
        await sampleBoard.setApp(id, status);
        recordTransition(id, true, card.status, status);
      } else {
        const from = await setAppStatus(config, id, status);
        recordTransition(id, false, from, status);
      }
    });
  }
  if (!column) throw new Error("No column");
  const status = COLUMN_TO_STATUS[column];
  const key = sample ? id : taskActivityKey(id);
  await writeStatusInOrder(key, async () => {
    if (sample) {
      const from = sampleStatus(findSampleCard(id));
      if (from === status) return;
      await sampleBoard.move(id, column, at);
      recordTransition(key, true, from, status, undefined, at);
    } else {
      const page = await getBoardTask(id);
      if (column === "done" && at && isRunning(page.id)) throw new ActiveCardRunError();
      await moveNotionTask(page, status, at);
    }
  });
}

async function moveNotionTask(page: NotionPage, status: string, at?: string) {
  const from = taskStatus(page);
  const key = taskActivityKey(page.id);
  const completed = status === COLUMN_TO_STATUS.done ? (at ?? new Date().toISOString()).slice(0, 10) : undefined;
  if (from === status) {
    if (completed && at) {
      if (read.date(page, P.completed) !== completed) {
        await updatePage(page.id, { [P.completed]: write.date(completed) });
      }
      correctTransitionTime(key, status, at);
    }
    return;
  }
  await updatePage(page.id, {
    [P.status]: write.status(status),
    ...(completed ? { [P.completed]: write.date(completed) } : {}),
  });
  recordTransition(key, false, from, status, undefined, at);
}

const REVIEW_STATUSES = ["Waiting", "Needs review"];
const awaitingReview = (page: NotionPage) => REVIEW_STATUSES.includes(taskStatus(page)) && !isRunning(page.id);
const prMarkerAwaitingLink = (page: NotionPage) =>
  awaitingReview(page) && Boolean(read.select(page, P.agent)) && page.properties[P.pullRequest]?.type === "url"
    && !read.url(page, P.pullRequest) ? emmyPrMarker(page.id, read.text(page, P.result)) : null;

async function linkAgentPull(page: NotionPage, owner: string, token: string): Promise<string | null> {
  const marker = prMarkerAwaitingLink(page);
  if (!marker) return null;
  const link = await findGithubPullByMarker(marker, owner, token);
  if (!link) return null;
  let linked = false;
  await writeStatusInOrder(taskActivityKey(page.id), async () => {
    const current = await getBoardTask(page.id);
    if (prMarkerAwaitingLink(current) !== marker) return;
    await updatePage(page.id, { [P.pullRequest]: write.url(link) });
    linked = true;
  });
  return linked ? link : null;
}

export async function syncMergedPullRequests(token: string, searchOwner = process.env.GITHUB_PR_SEARCH_OWNER?.trim()) {
  const tasks = loadConfig().board?.notion.tasks;
  if (!tasks || !hasNotion()) return;
  const owner = searchOwner && /^[a-z\d-]+$/i.test(searchOwner) ? searchOwner : null;
  const pages = await queryDataSource(tasks, {
    or: REVIEW_STATUSES.map(equals => ({ property: P.status, status: { equals } })),
  });
  for (const page of pages) {
    if (!awaitingReview(page)) continue;
    try {
      const link = read.url(page, P.pullRequest) ?? (owner ? await linkAgentPull(page, owner, token) : null);
      const pull = githubPullPath(link);
      if (!pull || !await isGithubPullMerged(pull, token)) continue;
      await writeStatusInOrder(taskActivityKey(page.id), async () => {
        const current = await getBoardTask(page.id);
        if (awaitingReview(current) && githubPullPath(read.url(current, P.pullRequest)) === pull) {
          await moveNotionTask(current, COLUMN_TO_STATUS.done);
        }
      });
    } catch (err) {
      console.error(`[pr-sync] Could not check ${page.id}:`, err);
    }
  }
}

export function startPrMergeLoop(token: string) {
  if (g.__ccPrMergeLoop || !hasNotion()) return;
  g.__ccPrMergeLoop = true;
  registerLoop("pr-merge", 5 * 60_000);
  const tick = async () => {
    loopStarted("pr-merge");
    try { await syncMergedPullRequests(token); loopFinished("pr-merge"); }
    catch (err) { console.error("[pr-sync] Check failed:", err); loopFinished("pr-merge", err); }
    setTimeout(tick, 5 * 60_000).unref();
  };
  void tick();
}

function findSampleCard(id: string) {
  const card = sampleBoard().cards.find(c => c.id === id);
  if (!card) throw new Error("No board card found");
  return card;
}

type TaskTitleCandidate = { id: string; title: string; status: string };

export class TaskTitleMatchError extends Error {
  readonly candidates: TaskTitleCandidate[];

  constructor(candidates: TaskTitleCandidate[]) {
    super("Expected exactly one board task with that title");
    this.candidates = candidates;
  }
}

const asTitleCandidate = (page: NotionPage): TaskTitleCandidate => ({
  id: page.id, title: read.title(page, P.name), status: taskStatus(page),
});
const titleWords = (title: string) => title.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

async function findTaskTitleCandidates(tasks: string, title: string): Promise<TaskTitleCandidate[]> {
  const words = titleWords(title);
  const significant = words.filter(word => word.length >= 3);
  const terms = [...new Set(significant.length ? significant : words)]
    .sort((a, b) => b.length - a.length).slice(0, 12);
  if (!terms.length) return [];

  const pages = await queryDataSource(tasks, {
    or: terms.map(term => ({ property: P.name, title: { contains: term } })),
  });
  const normalized = words.join(" ");
  return pages.map(page => {
    const card = asTitleCandidate(page);
    const candidate = titleWords(card.title).join(" ");
    const overlap = terms.filter(term => candidate.includes(term)).length;
    const rank = candidate === normalized ? 2 : candidate.includes(normalized) ? 1 : 0;
    return { card, overlap, rank };
  }).filter(candidate => candidate.overlap > 0)
    .sort((a, b) => b.rank - a.rank || b.overlap - a.overlap ||
      a.card.title.localeCompare(b.card.title) || a.card.id.localeCompare(b.card.id))
    .slice(0, 10).map(candidate => candidate.card);
}

export async function findNotionTaskIdByTitle(title: string): Promise<string> {
  const tasks = loadConfig().board?.notion.tasks;
  if (!tasks) throw new Error("No tasks data source configured");
  const pages = await queryDataSource(tasks, { property: P.name, title: { equals: title } });
  const matches = pages.filter(page => read.title(page, P.name) === title);
  if (matches.length === 1) return matches[0].id;
  throw new TaskTitleMatchError(matches.length
    ? matches.map(asTitleCandidate)
    : await findTaskTitleCandidates(tasks, title));
}

function isBoardTaskDataSource(dataSourceId: string | undefined, tasks: string) {
  return dataSourceId?.replaceAll("-", "") === tasks.replaceAll("-", "");
}

async function getBoardTask(id: string) {
  const tasks = loadConfig().board?.notion.tasks;
  if (!tasks) throw new Error("No tasks data source configured");
  const page = await getPage(id);
  if (!isBoardTaskDataSource(page.parent.data_source_id, tasks)) throw new Error("Not a board task");
  return page;
}

async function cardLinkTarget(id: string, sample: boolean): Promise<string> {
  const key = normalizeCardId(id);
  if (!key || key.startsWith("app:")) throw new Error("Pick two task or agent cards");
  if (sample) {
    const card = sampleBoard().cards.find(c => normalizeCardId(c.id) === key);
    if (!card) throw new Error("No board card found");
    return card.id;
  }
  const page = await getBoardTask(id);
  if (page.archived || page.in_trash) throw new Error("No board card found");
  return page.id;
}

export async function addBoardCardLink(fromId: string, toId: string, kind: CardLinkKind) {
  const sample = !hasNotion();
  const [from, to] = await Promise.all([cardLinkTarget(fromId, sample), cardLinkTarget(toId, sample)]);
  addCardLink(from, to, kind, sample);
}

export async function removeBoardCardLink(fromId: string, toId: string, kind: CardLinkKind) {
  if (typeof fromId !== "string" || typeof toId !== "string") throw new Error("Pick two task or agent cards");
  removeCardLink(fromId.trim(), toId.trim(), kind, !hasNotion());
}

export async function getActiveBlockerIds(id: string): Promise<string[]> {
  const sample = !hasNotion();
  const links = readCardLinks(id, sample);
  if (!links?.blockedBy?.length) return [];
  if (sample) {
    const cardsById = new Map(sampleBoard().cards.map(card => [normalizeCardId(card.id), card]));
    const card = cardsById.get(normalizeCardId(id));
    return card ? activeBlockers(card, cardsById).map(blocker => blocker.id) : [];
  }
  const tasks = loadConfig().board?.notion.tasks;
  if (!tasks) return [];
  const blockers = await Promise.all(links.blockedBy.map(async blockerId => {
    try {
      const page = await getPage(blockerId);
      if (isBoardTaskDataSource(page.parent.data_source_id, tasks) &&
          !page.archived && !page.in_trash && taskStatus(page) !== COLUMN_TO_STATUS.done) return page.id;
    } catch (err) {
      if (!(err instanceof Error) || !err.message.startsWith("Notion 404:")) throw err;
    }
  }));
  return blockers.filter(id => id !== undefined);
}

export async function activityTarget(id: string) {
  if (typeof id !== "string" || !id.trim()) throw new Error("No card id");
  if (!hasNotion()) return { key: findSampleCard(id).id, sample: true };
  const key = id.startsWith("app:") ? await getAppActivityId(loadConfig(), id) : taskActivityKey((await getBoardTask(id)).id);
  return { key, sample: false };
}

export async function getCardActivity(id: string) {
  const { key, sample } = await activityTarget(id);
  return readActivity(key, sample).map(displayActivity);
}

const displayActivity = (entry: CardActivity): CardActivity =>
  entry.kind === "result" ? { ...entry, text: displayDispatchResult(entry.text) } : entry;

export async function addCardComment(id: string, text: string) {
  if (typeof text !== "string" || !(text = text.trim())) throw new Error("Write a comment first");
  if (text.length > COMMENT_LIMIT) throw new Error(`Comments can be at most ${COMMENT_LIMIT} characters`);
  const { key, sample } = await activityTarget(id);
  recordActivity(key, sample, { kind: "comment", text });
  return readActivity(key, sample).map(displayActivity);
}

export async function deleteCardComment(id: string, entryId: string) {
  if (typeof entryId !== "string" || !entryId.trim()) throw new Error("No comment id");
  const { key, sample } = await activityTarget(id);
  return deleteActivityComment(key, sample, entryId).map(displayActivity);
}

async function imageTarget(id: string) {
  if (typeof id !== "string" || !id.trim()) throw new Error("No card id");
  if (id.startsWith("app:")) throw new Error("Only task or agent cards support images");
  if (!hasNotion()) return { key: findSampleCard(id).id, sample: true };
  return { key: (await getBoardTask(id)).id, sample: false };
}

export async function getCardImages(id: string) {
  const { key, sample } = await imageTarget(id);
  return sample ? sampleBoard.images(key) : listImageBlocks(key);
}

export async function addCardImage(id: string, file: { name: string; type: string; data: Uint8Array }) {
  const error = imageFileError(file.data.byteLength, file.type);
  if (error) throw new Error(error);
  const name = file.name.trim() || "Image";
  const { key, sample } = await imageTarget(id);
  if (sample) {
    return sampleBoard.addImage(key, {
      id: randomUUID(), name, createdAt: new Date().toISOString(),
      url: `data:${file.type};base64,${Buffer.from(file.data).toString("base64")}`,
    });
  }
  await uploadImageBlock(key, { ...file, name });
  return listImageBlocks(key);
}

export async function deleteCardImage(id: string, imageId: string) {
  if (typeof imageId !== "string" || !imageId.trim()) throw new Error("No image id");
  const { key, sample } = await imageTarget(id);
  if (sample) return sampleBoard.removeImage(key, imageId);
  const images = await listImageBlocks(key);
  if (!images.some(image => image.id === imageId)) throw new Error("No image found on this card");
  await deleteBlock(imageId);
  return images.filter(image => image.id !== imageId);
}

export async function createCard(input: NewCard): Promise<string> {
  const config: AppConfig = loadConfig();
  const title = input.title.trim();
  if (!title) throw new Error("A card needs a title");
  const column = input.column ?? "backlog";
  const agent = normalizeAgent(input.agent);
  const parentId = input.parentId?.trim() || null;
  if (parentId?.startsWith("app:")) throw new Error("Application cards cannot be parent cards");
  checkSchedule(input);
  if (!hasNotion()) return sampleBoard.add({ ...input, title, column, agent, parentId });
  const props: Record<string, unknown> = { [P.name]: write.title(title), [P.status]: write.status(COLUMN_TO_STATUS[column]) };
  if (column === "done") {
    const { y, m, d } = localParts(Date.now(), config.timezone);
    props[P.completed] = write.date(`${y}-${pad(m)}-${pad(d)}`);
  }
  if (input.area) props[P.area] = write.select(input.area);
  if (input.projectId) props[P.project] = write.relation([input.projectId]);
  if (parentId) props[P.parent] = write.relation([parentId]);
  if (agent) props[P.agent] = write.select(agent);
  if (input.request) props[P.request] = write.text(input.request);
  if (input.priority) props[P.priority] = write.select(input.priority);
  if (input.estimate != null) props[P.estimate] = write.number(input.estimate);
  if (input.due) props[P.due] = write.date(input.due);
  if (input.start) props[P.schedule] = writeSchedule(input.start, input.end ?? null, config.timezone);
  const page = await createPage(config.board!.notion.tasks, props, OPTIONAL_CARD_PROPERTIES);
  if (parentId) writeParentId(taskActivityKey(page.id), false, parentId);
  if (input.estimate != null && !(P.estimate in page.properties)) writeEstimate(taskActivityKey(page.id), false, input.estimate);
  return page.id;
}

const isColumn = (value: unknown): value is Column => COLUMNS.some(col => col.id === value);

/** Splits a task or agent card into sub cards that inherit its area, project, priority and due date, each with its own agent. */
export async function splitCard(parentId: string, subCards: SubCardDraft[], column?: Column): Promise<string[]> {
  if (typeof parentId !== "string" || !parentId.trim() || parentId.startsWith("app:")) {
    throw new Error("Pick a task or agent card to split");
  }
  if (!Array.isArray(subCards) || subCards.length === 0) {
    throw new Error("Add at least one sub card");
  }
  if (subCards.length > 20) {
    throw new Error("Split into at most 20 sub cards at once");
  }
  if (column !== undefined && !isColumn(column)) {
    throw new Error("Invalid column");
  }

  const drafts = subCards.map((sub, index) => {
    if (!sub || typeof sub !== "object") throw new Error(`Sub card ${index + 1} is invalid`);
    const title = typeof sub.title === "string" ? sub.title.trim() : "";
    if (!title) throw new Error(`Sub card ${index + 1} needs a title`);
    const agent = normalizeAgent(sub.agent);
    if (agent != null && !AGENTS.some(name => name === agent)) throw new Error("Pick a supported agent");
    if (sub.request !== undefined && typeof sub.request !== "string") throw new Error("Invalid request");
    if (sub.column !== undefined && !isColumn(sub.column)) throw new Error("Invalid column");
    return { title, agent: agent ?? null, request: sub.request?.trim() || "", column: sub.column };
  });

  let inherited: { parentId: string; area: string | null; projectId: string | null; priority: Card["priority"]; due: string | undefined; column: Column };
  if (!hasNotion()) {
    const parent = findSampleCard(parentId.trim());
    if (parent.source === "app") throw new Error("Pick a task or agent card to split");
    if (parent.parentId) throw new Error("Sub cards can't be split further");
    const defaultCol = column ?? (parent.column === "waiting" || parent.column === "done" ? "backlog" : parent.column);
    inherited = { parentId: parent.id, area: parent.area, projectId: parent.projectId, priority: parent.priority, due: parent.due, column: defaultCol };
  } else {
    const page = await getBoardTask(parentId.trim());
    if (taskParentId(page)) throw new Error("Sub cards can't be split further");
    const parentCol = STATUS_TO_COLUMN[taskStatus(page)] ?? "backlog";
    const defaultCol = column ?? (parentCol === "waiting" || parentCol === "done" ? "backlog" : parentCol);
    inherited = {
      parentId: page.id,
      area: read.select(page, P.area),
      projectId: read.relation(page, P.project)[0] ?? null,
      priority: taskPriority(page),
      due: taskDue(page),
      column: defaultCol,
    };
  }

  const ids: string[] = [];
  try {
    for (const draft of drafts) {
      ids.push(await createCard({
        title: draft.title,
        parentId: inherited.parentId,
        area: inherited.area,
        projectId: inherited.projectId,
        priority: inherited.priority ?? null,
        due: inherited.due ?? null,
        agent: draft.agent,
        request: draft.agent ? draft.request : "",
        column: draft.column ?? inherited.column,
      }));
    }
  } catch (err) {
    await Promise.allSettled(ids.map(id => deleteCard(id)));
    throw err;
  }
  return ids;
}

export async function editCard(id: string, input: CardEdits): Promise<string> {
  if (typeof id !== "string" || !id.trim() || id.startsWith("app:")) throw new Error("Pick a task or agent card to edit");
  const { area, projectId, request, priority, estimate, due, start, end } = input;
  const agent = normalizeAgent(input.agent);
  let { title } = input;
  if (title !== undefined) {
    if (typeof title !== "string" || !(title = title.trim())) throw new Error("A card needs a title");
  }
  if (agent != null && !AGENTS.some(name => name === agent)) throw new Error("Pick a supported agent");
  if (area != null && typeof area !== "string") throw new Error("Invalid area");
  if (projectId != null && typeof projectId !== "string") throw new Error("Invalid project");
  if (request !== undefined && typeof request !== "string") throw new Error("Invalid request");
  if ((start === undefined) !== (end === undefined)) throw new Error("Edit start and end together");
  checkSchedule({ priority, estimate, due, start, end });

  if (isRunning(id)) throw new Error("Wait for the run to finish before editing this card");
  if (!hasNotion()) {
    await sampleBoard.edit(id, { title, area, projectId, agent, request, priority, estimate, due, start, end });
    return id;
  }
  const tasks = loadConfig().board?.notion.tasks;
  if (!tasks) throw new Error("No tasks data source configured");
  const page = await getPage(id);
  if (page.parent.data_source_id?.replaceAll("-", "") !== tasks.replaceAll("-", "")) throw new Error("Not a board task");
  if (isRunning(page.id)) throw new Error("Wait for the run to finish before editing this card");

  const props: Record<string, unknown> = {};
  if (title !== undefined && title !== read.title(page, P.name)) props[P.name] = write.title(title);
  if (area !== undefined) props[P.area] = write.select(area);
  if (projectId !== undefined) props[P.project] = write.relation(projectId ? [projectId] : []);
  if (agent !== undefined) props[P.agent] = write.select(agent);
  if (request !== undefined && request.trim() !== read.text(page, P.request)) props[P.request] = write.text(request);
  if (priority !== undefined) props[P.priority] = write.select(priority);
  if (estimate !== undefined) props[P.estimate] = write.number(estimate);
  if (due !== undefined) props[P.due] = write.date(due);
  if (start !== undefined) props[P.schedule] = writeSchedule(start, end ?? null, loadConfig().timezone);
  await updatePage(page.id, props, OPTIONAL_CARD_PROPERTIES);
  if (estimate !== undefined && !(P.estimate in page.properties)) writeEstimate(taskActivityKey(page.id), false, estimate);
  return page.id;
}

export async function deleteCard(id: string): Promise<void> {
  if (id.startsWith("app:")) throw new Error("Only task or agent cards can be deleted");
  if (isRunning(id)) throw new Error("Wait for the run to finish before deleting this card");
  if (!hasNotion()) return sampleBoard.remove(id);

  const tasks = loadConfig().board?.notion.tasks;
  if (!tasks) throw new Error("No tasks data source configured");
  const page = await getPage(id);
  if (page.parent.data_source_id?.replaceAll("-", "") !== tasks.replaceAll("-", "")) throw new Error("Not a board task");
  if (isRunning(page.id)) throw new Error("Wait for the run to finish before deleting this card");
  await trashPage(page.id);
  writeParentId(taskActivityKey(page.id), false, null);
  writeEstimate(taskActivityKey(page.id), false, null);
  clearParentIdReferences(page.id, false);
  clearCardLinks(page.id, false);
}

type AgentStatus = "Running" | "Needs review" | "Waiting";

export async function disarmPreviousRunPull(id: string): Promise<(() => Promise<void>) | undefined> {
  let restore: (() => Promise<void>) | undefined;
  await writeStatusInOrder(taskActivityKey(id), async () => {
    const page = await getBoardTask(id);
    if (!REVIEW_STATUSES.includes(taskStatus(page))) {
      throw new Error("Follow-ups are only available for cards in Waiting / Needs review");
    }
    const result = read.text(page, P.result);
    const marker = emmyPrMarker(page.id, result);
    const pull = read.url(page, P.pullRequest);
    if (!marker && !pull) return;
    const disarmedResult = marker ? result.split("\n").filter(line => line.trim() !== marker).join("\n").trim() : result;
    await updatePage(page.id, {
      ...(marker ? { [P.result]: write.text(disarmedResult) } : {}),
      ...(pull ? { [P.pullRequest]: write.url(null) } : {}),
    });
    restore = () => writeStatusInOrder(taskActivityKey(page.id), async () => {
      const current = await getBoardTask(page.id);
      if (!REVIEW_STATUSES.includes(taskStatus(current)) || read.text(current, P.result) !== disarmedResult
          || read.url(current, P.pullRequest)) return;
      await updatePage(page.id, {
        ...(marker ? { [P.result]: write.text(result) } : {}),
        ...(pull ? { [P.pullRequest]: write.url(pull) } : {}),
      });
    });
  });
  return restore;
}

async function updateAgentPage(page: NotionPage, status: AgentStatus, result?: string, agent?: RoutableAgentName, preservePrTracking = false) {
  const effectiveAgent = normalizeAgent(agent ?? read.select(page, P.agent));
  const resetPull = !preservePrTracking && Boolean(read.url(page, P.pullRequest)) && Boolean(effectiveAgent)
    && ((status === "Running" && !isLinusWebhookAgent(effectiveAgent))
      || (REVIEW_STATUSES.includes(status) && Boolean(result && emmyPrMarker(page.id, result))));
  const previousMarker = preservePrTracking && result !== undefined ? emmyPrMarker(page.id, read.text(page, P.result)) : null;
  await updatePage(page.id, {
    [P.status]: write.status(status),
    ...(result !== undefined ? { [P.result]: write.text(previousMarker ? `${result}\n${previousMarker}` : result) } : {}),
    ...(agent ? { [P.agent]: write.select(agent) } : {}),
    ...(resetPull ? { [P.pullRequest]: write.url(null) } : {}),
  });
}

function isUnrunAuto(page: NotionPage) {
  if (taskStatus(page) !== COLUMN_TO_STATUS.week || read.select(page, P.agent) !== "Auto" || read.text(page, P.result)) return false;
  const key = taskActivityKey(page.id);
  return !hasAutoRunClaim(key) && !readActivity(key, false).some(entry =>
    entry.kind === "result" || (entry.kind === "status" && entry.to === "Running"));
}

function autoRunVersion(page: NotionPage) {
  const schedule = read.dateRange(page, P.schedule);
  return createHash("sha256").update(JSON.stringify([
    page.last_edited_time,
    read.title(page, P.name), read.text(page, P.request),
    read.date(page, P.due), read.select(page, P.priority),
    read.select(page, P.area), taskStatus(page), read.select(page, P.agent),
    schedule?.start, schedule?.end, schedule?.time_zone,
  ])).digest("hex");
}

export type AutoRunSelection = { agent: RoutableAgentName; version: string };

export async function listWeekAutoCards(): Promise<(Card & { version: string })[]> {
  const config = loadConfig();
  const tasks = config.board?.notion.tasks;
  if (!tasks || !hasNotion()) return [];
  const pages = await queryDataSource(tasks, {
    and: [
      { property: P.status, status: { equals: COLUMN_TO_STATUS.week } },
      { property: P.agent, select: { equals: "Auto" } },
    ],
  });
  const projects = new Map<string, Project>();
  const candidates = await Promise.all(pages.filter(isUnrunAuto).map(async page =>
    (await getActiveBlockerIds(page.id)).length ? undefined : {
      ...taskCard(page, projects, config.timezone), version: autoRunVersion(page),
    }));
  return candidates.filter(card => card !== undefined).sort(compareWeekCards);
}

export async function beginAutoRun(id: string, selection?: AutoRunSelection): Promise<Card | undefined> {
  const key = taskActivityKey(id);
  let card: Card | undefined;
  await writeStatusInOrder(key, async () => {
    const page = await getBoardTask(id);
    if (!isUnrunAuto(page) || (selection && selection.version !== autoRunVersion(page))) return;
    const config = loadConfig();
    const projects = new Map<string, Project>();
    if (!read.select(page, P.area) && read.relation(page, P.project).length) {
      for (const project of await queryDataSource(config.board!.notion.projects)) {
        projects.set(project.id, projectFrom(project));
      }
    }
    if ((await getActiveBlockerIds(page.id)).length || !claimAutoRun(key)) return;
    await updateAgentPage(page, "Running", "", selection?.agent);
    recordTransition(key, false, taskStatus(page), "Running");
    card = taskCard(page, projects, config.timezone);
    if (selection) card.agent = selection.agent;
  });
  return card;
}

/** Used by the agent runner: status + result text on an agent card. */
export async function setAgentState(id: string, status: AgentStatus, result?: string, saved?: { text: string; file?: string }, { reason, preservePrTracking }: { reason?: "dispatched"; preservePrTracking?: boolean } = {}): Promise<void> {
  const sample = !hasNotion();
  const key = sample ? id : taskActivityKey(id);
  await writeStatusInOrder(key, async () => {
    let from: string;
    if (sample) {
      from = sampleStatus(findSampleCard(id));
      await sampleBoard.agent(id, status, result);
    } else {
      const page = await getPage(id);
      from = taskStatus(page);
      await updateAgentPage(page, status, result, undefined, preservePrTracking);
    }
    recordTransition(key, sample, from, status, saved ?? (result ? { text: result } : undefined), undefined, reason);
  });
}

export async function setCardContextUrl(id: string, url: string | null, expectedUrl?: string): Promise<void> {
  if (!id.trim() || id.startsWith("app:")) throw new Error("Pick a task or agent card");
  if (url !== null && !isContextUrl(url)) throw new Error("Context URL must be an HTTP or HTTPS URL");
  url = url?.trim() ?? null;
  if (!hasNotion()) {
    const card = findSampleCard(id);
    if (expectedUrl !== undefined && card.contextUrl !== expectedUrl) return;
    sampleBoard.setContextUrl(id, url);
    return;
  }
  const page = await getBoardTask(id);
  const key = taskActivityKey(page.id);
  await writeStatusInOrder(key, async () => {
    if (expectedUrl !== undefined && taskContextUrl(await getBoardTask(page.id)) !== expectedUrl) return;
    writeContextUrl(key, false, url);
    await updatePage(page.id, { [P.contextUrl]: write.url(url) }, OPTIONAL_CARD_PROPERTIES);
  });
}

/** One agent card, for the runner. */
export async function getAgentCard(id: string): Promise<Card> {
  const board = await getBoard({ includePullRequests: false });
  const card = board.cards.find(c => c.id === id);
  if (!card || card.source !== "agent" || !card.agent) throw new Error("Not an agent card");
  return card;
}
