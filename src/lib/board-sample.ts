import { cancellable } from "./run-state.ts";
import { AREAS, cardTitle, COLUMNS, isLinusWebhookAgent, localDate, NOTION_HEX, type Board, type Card, type CardEdits, type CardImage, type Column, type NewCard, type NewProject, type Project } from "./board-shared.ts";
import { appColumn } from "./apps.ts";
import { readContextUrl, writeContextUrl } from "./board-activity.ts";
import { addCardLink, clearCardLinks, readAllCardLinks } from "./board-links.ts";
import { loadConfig } from "./config.ts";
import { addDays, isoDate, localDateOf, mondayOf } from "./time.ts";

// In-memory board for development without NOTION_TOKEN. Changes last until the server restarts.

const g = globalThis as typeof globalThis & {
  __ccSampleCards?: { cards: Card[]; n: number };
  __ccSampleProjects?: Project[];
  __ccSampleImages?: Map<string, CardImage[]>;
};
const projects = (g.__ccSampleProjects ??= [
  { id: "p-cc", name: "Command Center", area: "Side Projects", color: NOTION_HEX.purple, active: true, link: null, url: "#" },
  { id: "p-ns", name: "Nightshift", area: "Vault / AI", color: NOTION_HEX.blue, active: true, link: null, url: "#" },
  { id: "p-hm", name: "Home agent (Aifred)", area: "Vault / AI", color: NOTION_HEX.pink, active: true, link: null, url: "#" },
  { id: "p-pf", name: "Portfolio site", area: "Portfolio", color: NOTION_HEX.green, active: true, link: null, url: "#" },
  { id: "p-dj", name: "DJ Tool", area: "Side Projects", color: NOTION_HEX.orange, active: false, link: null, url: "#" },
]);

const inDays = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));
const cycleDay = (weeksAgo: number) => isoDate(addDays(mondayOf(localDateOf(Date.now(), loadConfig().timezone)), -7 * weeksAgo));

const state = (g.__ccSampleCards ??= { cards: [], n: 0 });
const images = (g.__ccSampleImages ??= new Map<string, CardImage[]>());
const card = ({ contextUrl, ...c }: Partial<Card> & Pick<Card, "title" | "column" | "source">): Card => {
  const id = c.source === "app" ? `app:s${++state.n}` : `s${++state.n}`;
  if (contextUrl) writeContextUrl(id, true, contextUrl);
  const now = new Date(Date.now()).toISOString();
  return { id, status: c.status ?? c.column, area: null, projectId: null, sort: state.n, url: "#", createdAt: now,
    completedAt: c.column === "done" ? now : undefined, ...c };
};

const discordResult = `# Discord ideas digest

Four ideas surfaced this week. **Two are worth prototyping**: a weekly roundup and a way to flag decisions in busy threads.

## Build first

1. **Weekly roundup.** Collect highlights from opt-in channels and group them by project. Keep a link back to each discussion so readers can catch up in context.
2. **Decision markers.** Let moderators flag a message as a decision, then include it in the next digest with an owner and a follow-up date.

## Example digest entry

\`\`\`yaml
project: Community tooling
decision: Pilot the weekly roundup in one channel
owner: Community team
follow_up: Next Friday
\`\`\`

## Park for later

- **Topic dashboard:** wait until the weekly roundup shows what readers actually look for.
- **Automatic tagging:** try a small manual taxonomy before introducing a classifier.

## Next steps

Ask one channel to volunteer, draft the first digest by hand, and review it with two readers before automating collection. See the [Discord community moderation guide](https://discord.com/moderation) for guidance on working with channel moderators.
`;

const seed = !state.n;
if (seed) state.cards = [
  card({ source: "task", title: "Mock interview: system design", column: "week", area: "Job Search", priority: "High", estimate: 5, due: inDays(2), start: `${inDays(1)}T10:00`, end: `${inDays(1)}T11:30` }),
  card({ source: "task", ...cardTitle("Read debriefs\nthree companies"), column: "backlog", area: "Job Search", estimate: 2 }),
  card({ source: "task", title: "Board tab: drag and drop", column: "doing", area: "Side Projects", projectId: "p-cc", estimate: 5, due: inDays(2), createdAt: cycleDay(1) }),
  card({ source: "task", title: "Weather card", column: "done", area: "Side Projects", projectId: "p-cc", estimate: 3, start: inDays(-6), due: inDays(-2) }),
  card({ source: "task", title: "Add desktop theme toggle", column: "done", area: "Side Projects", projectId: "p-cc", estimate: 2, completedAt: cycleDay(1) }),
  card({ source: "task", title: "Draft case study template", column: "done", area: "Portfolio", projectId: "p-pf", estimate: 3, completedAt: cycleDay(2) }),
  card({ source: "task", title: "Publish the portfolio landing page", column: "done", area: "Portfolio", projectId: "p-pf", estimate: 5, completedAt: cycleDay(2) }),
  card({ source: "task", title: "Planner prompt: fewer fun builds", column: "backlog", area: "Vault / AI", projectId: "p-ns", estimate: 2, start: inDays(3), due: inDays(9) }),
  card({ source: "task", title: "Memory handling: RAG vs. notes", column: "doing", area: "Vault / AI", projectId: "p-hm", estimate: 8 }),
  card({ source: "task", title: "Case study page for the board", column: "week", area: "Portfolio", projectId: "p-pf", estimate: 5, due: inDays(5) }),
  card({ source: "task", title: "Book dentist", column: "backlog", area: "Personal", estimate: 1 }),
  card({ source: "task", title: "Return shoes", column: "waiting", area: "Personal", estimate: 1 }),
  card({ source: "agent", title: "Research the next interviewer", column: "backlog", area: "Job Search", estimate: 2, agent: "Claude Code", request: "Find the interviewer's background and write 5 tailored questions to ask." }),
  card({ source: "agent", title: "Draft case study outline", column: "week", area: "Portfolio", projectId: "p-pf", priority: "Medium", estimate: 3, due: inDays(4), start: inDays(0), end: inDays(3), agent: "Antigravity", request: "Outline the Command Center case study with architecture notes and screenshots to capture." }),
  card({ source: "agent", title: "Review the case study outline", column: "waiting", status: "Waiting", area: "Portfolio", projectId: "p-pf", estimate: 2, agent: "Linus", request: "Suggest improvements to the Command Center case study outline.", contextUrl: "https://app.devin.ai/sessions/428b8e67e7fa43d6981bc0434697347c" }),
  card({ source: "agent", title: "Summarize this week's Discord ideas", column: "waiting", status: "Needs review", area: "Vault / AI", estimate: 3, agent: "Aifred", meta: "Agent finished · review the result", result: discordResult }),
  card({ source: "app", title: "Acme Voice AI", subtitle: "Solutions Engineer", column: "doing", status: "HM Interview", area: "Job Search", meta: "Next: HM interview · 12/10" }),
  card({ source: "app", title: "Example Labs", subtitle: "Forward Deployed Engineer", column: "waiting", status: "Pending", area: "Job Search", meta: "Applied 12/01" }),
  card({ source: "app", title: "Sample Corp", subtitle: "Sales Engineer", column: "done", status: "Rejected", area: "Job Search", meta: "Applied 11/18" }),
  card({ source: "task", title: "Send thank-you notes", column: "week", area: "Job Search", priority: "High", estimate: 1, due: inDays(-1) }),
  card({ source: "task", title: "Renew passport", column: "week", area: "Personal", priority: "Low", estimate: 1 }),
  card({ source: "agent", title: "Triage weekly backlog and pick an agent", column: "week", area: "Vault / AI", projectId: "p-cc", estimate: 2, agent: "Auto", request: "Pick whether Aifred, Claude Code, Antigravity, or Linus should handle this task and run it." }),
];

if (seed) {
  const id = (title: string) => state.cards.find(c => c.title === title)!.id;
  addCardLink(id("Board tab: drag and drop"), id("Draft case study outline"), "blocks", true);
  addCardLink(id("Case study page for the board"), id("Draft case study outline"), "duplicate", true);
}

function sampleBoard(): Omit<Board, "weekLabel" | "agentOptions" | "timezone" | "velocity"> {
  const linksById = readAllCardLinks(true);
  const visibleCards = state.cards.map(c => ({ ...c,
    area: c.area ?? projects.find(p => p.id === c.projectId)?.area ?? null,
    contextUrl: readContextUrl(c.id, true),
    links: linksById.get(c.id),
    ...(cancellable.has(c.id) ? { canCancelRun: true } : {}),
  }));
  return { source: "sample", columns: COLUMNS, areas: AREAS, projects: projects.map(p => ({ ...p })), cards: visibleCards, warnings: [], fetchedAt: Date.now() };
}

const touch = (id: string, f: (c: Card) => Card) => { state.cards = state.cards.map(c => (c.id === id ? { ...f(c), sort: -Date.now() } : c)); };

sampleBoard.move = async (id: string, column: Column, at?: string) =>
  touch(id, c => ({ ...c, column, status: column, completedAt: column === "done" ? (at ?? new Date(Date.now()).toISOString()) : undefined }));
sampleBoard.setContextUrl = (id: string, url: string | null) => writeContextUrl(id, true, url);
sampleBoard.setApp = async (id: string, status: string) => touch(id, c => {
  const column = appColumn(status, 0) ?? "waiting";
  return { ...c, status, column, completedAt: column === "done" ? new Date(Date.now()).toISOString() : undefined };
});
sampleBoard.add = async (c: NewCard & { column: Column }) => {
  const added = card({ source: c.agent ? "agent" : "task", ...cardTitle(c.title), column: c.column, area: c.area ?? null, projectId: c.projectId ?? null, ...(c.parentId ? { parentId: c.parentId } : {}), agent: c.agent ?? undefined, request: c.request, priority: c.priority ?? undefined, estimate: c.estimate ?? undefined, due: c.due ?? undefined, start: c.start ?? undefined, end: (c.start && c.end) || undefined, sort: -Date.now() });
  state.cards.push(added);
  return added.id;
};
sampleBoard.images = (id: string) => images.get(id) ?? [];
sampleBoard.addImage = (id: string, image: CardImage) => {
  const next = [...sampleBoard.images(id), image];
  images.set(id, next);
  return next;
};
sampleBoard.removeImage = (id: string, imageId: string) => {
  const current = sampleBoard.images(id);
  const next = current.filter(image => image.id !== imageId);
  if (next.length === current.length) throw new Error("No image found on this card");
  if (next.length) images.set(id, next);
  else images.delete(id);
  return next;
};
sampleBoard.edit = async (id: string, { title, area, projectId, agent, request, priority, estimate, due, start, end }: CardEdits) => {
  if (!state.cards.some(c => c.id === id && c.source !== "app")) throw new Error("Not a board task");
  touch(id, c => ({
    ...c,
    ...(title !== undefined ? cardTitle(title) : {}),
    ...(projectId !== undefined ? { projectId } : {}),
    ...(area !== undefined ? { area } : {}),
    ...(agent !== undefined ? { agent: agent ?? undefined, source: agent ? "agent" : "task" } : {}),
    ...(request !== undefined ? { request: request || undefined } : {}),
    ...(priority !== undefined ? { priority: priority ?? undefined } : {}),
    ...(estimate !== undefined ? { estimate: estimate ?? undefined } : {}),
    ...(due !== undefined ? { due: due || undefined } : {}),
    ...(start !== undefined ? { start: start || undefined, end: (start && end) || undefined } : {}),
  }));
};
sampleBoard.remove = async (id: string) => {
  if (!state.cards.some(c => c.id === id && c.source !== "app")) throw new Error("Not a board task");
  state.cards = state.cards
    .filter(c => c.id !== id)
    .map(c => (c.parentId === id ? { ...c, parentId: undefined } : c));
  images.delete(id);
  clearCardLinks(id, true);
};
sampleBoard.addProject = ({ name, area }: NewProject): Project => {
  const project = { id: `p-${crypto.randomUUID()}`, name, area: area ?? null, color: NOTION_HEX.gray, active: true, link: null, url: "#" };
  projects.push(project);
  return project;
};
sampleBoard.updateProjectColor = (id: string, color: string): Project => {
  const index = projects.findIndex(p => p.id === id);
  if (index === -1) throw new Error("Not a board project");
  return (projects[index] = { ...projects[index], color });
};
sampleBoard.removeProject = (id: string) => {
  const index = projects.findIndex(p => p.id === id);
  if (index === -1) throw new Error("Not a board project");
  const project = projects[index];
  state.cards = state.cards.map(c => c.projectId === id ? { ...c, projectId: null, area: c.area ?? project.area } : c);
  projects.splice(index, 1);
};
sampleBoard.agent = async (id: string, status: string, result?: string) =>
  touch(id, c => ({
    ...c, status, column: status === "Running" ? "doing" : "waiting",
    meta: status === "Running" ? "Agent running…" : status === "Needs review" ? "Agent finished · review the result"
      : result === "Run cancelled." ? "Agent run cancelled" : isLinusWebhookAgent(c.agent) ? undefined : "Agent run failed",
    result: result ?? c.result,
  }));

export { sampleBoard };
