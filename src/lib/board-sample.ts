import { AREAS, COLUMNS, NOTION_HEX, type Board, type Card, type Column, type NewCard, type Project } from "./board-shared.ts";
import { appColumn } from "./apps.ts";

// In-memory board for development without NOTION_TOKEN. Moves and new cards last until the server restarts.

const projects: Project[] = [
  { id: "p-cc", name: "Command Center", area: "Side Projects", color: NOTION_HEX.purple, active: true, link: null, url: "#" },
  { id: "p-ns", name: "Nightshift", area: "Vault / AI", color: NOTION_HEX.blue, active: true, link: null, url: "#" },
  { id: "p-hm", name: "Home agent (Hermes)", area: "Vault / AI", color: NOTION_HEX.pink, active: true, link: null, url: "#" },
  { id: "p-pf", name: "Portfolio site", area: "Portfolio", color: NOTION_HEX.green, active: true, link: null, url: "#" },
  { id: "p-dj", name: "DJ Tool", area: "Side Projects", color: NOTION_HEX.orange, active: false, link: null, url: "#" },
];

let n = 0;
const card = (c: Partial<Card> & Pick<Card, "title" | "column" | "source">): Card =>
  ({ id: c.source === "app" ? `app:s${++n}` : `s${++n}`, status: c.status ?? c.column, area: null, projectId: null, sort: n, url: "#", ...c });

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

let cards: Card[] = [
  card({ source: "task", title: "Mock interview: system design", column: "week", area: "Job Search" }),
  card({ source: "task", title: "Read debriefs", subtitle: "three companies", column: "backlog", area: "Job Search" }),
  card({ source: "task", title: "Board tab: drag and drop", column: "doing", area: "Side Projects", projectId: "p-cc" }),
  card({ source: "task", title: "Weather card", column: "done", area: "Side Projects", projectId: "p-cc" }),
  card({ source: "task", title: "Planner prompt: fewer fun builds", column: "backlog", area: "Vault / AI", projectId: "p-ns" }),
  card({ source: "task", title: "Memory handling: RAG vs. notes", column: "doing", area: "Vault / AI", projectId: "p-hm" }),
  card({ source: "task", title: "Case study page for the board", column: "week", area: "Portfolio", projectId: "p-pf" }),
  card({ source: "task", title: "Book dentist", column: "backlog", area: "Personal" }),
  card({ source: "task", title: "Return shoes", column: "waiting", area: "Personal" }),
  card({ source: "agent", title: "Research the next interviewer", column: "backlog", area: "Job Search", agent: "Claude Code", request: "Find the interviewer's background and write 5 tailored questions to ask." }),
  card({ source: "agent", title: "Summarize this week's Discord ideas", column: "waiting", status: "Needs review", area: "Vault / AI", agent: "Hermes", meta: "Agent finished · review the result", result: discordResult }),
  card({ source: "app", title: "Acme Voice AI", subtitle: "Solutions Engineer", column: "doing", status: "HM Interview", area: "Job Search", meta: "Next: HM interview · 12/10" }),
  card({ source: "app", title: "Example Labs", subtitle: "Forward Deployed Engineer", column: "waiting", status: "Pending", area: "Job Search", meta: "Applied 12/01" }),
  card({ source: "app", title: "Sample Corp", subtitle: "Sales Engineer", column: "done", status: "Rejected", area: "Job Search", meta: "Applied 11/18" }),
];

function sampleBoard(): Board {
  return { source: "sample", columns: COLUMNS, areas: AREAS, projects, cards: cards.map(c => ({ ...c })), warnings: [], fetchedAt: Date.now() };
}

const touch = (id: string, f: (c: Card) => Card) => { cards = cards.map(c => (c.id === id ? { ...f(c), sort: -Date.now() } : c)); };

sampleBoard.move = async (id: string, column: Column) => touch(id, c => ({ ...c, column, status: column }));
sampleBoard.setApp = async (id: string, status: string) => touch(id, c => ({ ...c, status, column: appColumn(status, 0) ?? "waiting" }));
sampleBoard.add = async (c: NewCard & { column: Column }) => {
  cards.push(card({ source: c.agent ? "agent" : "task", title: c.title, column: c.column, area: c.area ?? null, projectId: c.projectId ?? null, agent: c.agent ?? undefined, request: c.request }));
  cards[cards.length - 1].sort = -Date.now();
};
sampleBoard.agent = async (id: string, status: string, result?: string) =>
  touch(id, c => ({
    ...c, status, column: status === "Running" ? "doing" : "waiting",
    meta: status === "Running" ? "Agent running…" : status === "Needs review" ? "Agent finished · review the result" : "Agent run failed",
    result: result ?? c.result,
  }));

export { sampleBoard };
