# Command Center

A local-first personal dashboard built with Next.js 16, React 19, and TypeScript. It turns your Google Calendar into
time-use summaries and pairs them with a Notion/Sheets Kanban board, coding and personal agent runs, a project roadmap,
and iMessage drift alerts. Designed to run on an always-on Mac and open as a pinned tab over Tailscale.

*Screenshots use the example config and a made-up calendar.*

**Week:** this week against your ideal schedule, with pace markers, 10-week sparklines, sleep, wins, and what's next.

![Week view](docs/screenshots/week.jpg)

**Day:** where today went, what today needs to keep each weekly target on pace, and the gaps you haven't logged.

![Day view](docs/screenshots/day.jpg)

**Board:** one Kanban for Notion tasks, job applications from a Google Sheet, and agent cards that run Claude Code,
Antigravity, Aifred, or Linus when you press Run. [aifred's 30-minute Hermes heartbeat](SETUP.md#aifreds-board-heartbeat-once-on-the-mini)
can route new **This week** + **Auto** cards to the right agent.

![Board view](docs/screenshots/board.jpg)

## What it does

- **Week** (`/`): actual vs. target hours per category (goals and limits), a pace marker midweek, a 7 × 24h strip in
  your Google Calendar colors, bedtime drift and hours slept, job applications count, daily Wins log with a Week/Month
  trophy shelf, the next 36 hours, and a Sunday review that can fill a weekly column in a Google Sheet
- **Day** (`/day`): hours logged so far, what each target needs today, a 24h timeline with unlogged gaps hatched,
  each category against a usual day of the same weekday, applications count, and daily Wins log
- **Board** (`/board`): shared columns (Backlog → This week → In progress → Waiting / Needs review → Done), filter
  chips per area/project/label, saved views, `Cmd+K` command palette, bulk edits, drag to move (writes back to Notion
  or the sheet), week-long cycles with carryover and velocity, point estimates and Insights, card templates and
  recurring cards, card dependencies, sub-card splitting, in-app notifications, installable mobile PWA, and agent cards
  (with isolated Git worktree PR runs, linked PR tracking, run history, and Markdown results)
- **Roadmap** (`/roadmap`): timeline view across projects
- **Drift alerts & standup** by iMessage, from the server on the Mac: past your planned bedtime and still up, behind
  pace on a goal at midweek checkpoints, at a daily cap (e.g. 2h of gaming), or morning standup digests for stalled
  cards. Includes alert history and 24h snooze; rare by design (weekly budget, quiet hours)
- Weather (Open-Meteo, no key) and a row of buttons that copy or run Claude Code slash commands
- Frosted-glass cards over a wallpaper, light and dark mode, works on a phone

Events are sorted into categories by ordered title rules (regexes, first match wins). Overlapping events count once
(the shortest wins), and gaps count as Unaccounted.

## Run it

Requires Node.js (v20+ for Next.js; v22+ for running TypeScript CLI/test scripts directly) and npm.

```bash
npm install
cp config/command-center.example.json config/command-center.json   # optional: make it yours
mkdir -p fixtures && [ -f fixtures/events.json ] || echo '[]' > fixtures/events.json  # empty fixture if none exists
npm run dev                                                        # http://localhost:4321
```

Without `GOOGLE_TOKEN_PATH`, the Week and Day views read Google Calendar API event resources from `fixtures/events.json`
(gitignored), and without `NOTION_TOKEN`, the Board and Roadmap show sample data. To connect live integrations, copy
`.env.local.example` to `.env.local` (unset `GOOGLE_TOKEN_PATH` or set `CALENDAR_SOURCE=fixture` to keep using
fixtures). Google sign-in, Notion, iMessage alerts, deploying to a Mac mini, and Tailscale are in
**[SETUP.md](SETUP.md)**. Design notes are in [docs/DESIGN.md](docs/DESIGN.md).

```bash
npx next typegen && npm run typecheck   # next typegen generates .next/types on a fresh clone
npm run lint
npm run build                           # production build; serve with `npm run start` (127.0.0.1:4321)
npm run validate                        # your rules vs. weeks you logged by hand (fixtures/sheet-hours.json)
npm run alerts:preview                  # preview drift alerts without sending
npm run standup:preview                 # preview morning standup digest
```

## Run a card with Aifred Jr (Orca)

1. In Aifred Jr's Orca chat, ask him to set up a [webhook automation](https://orca.dev/docs/bots/connectors#webhooks) for Command Center. Give the automation a saved prompt like:

   > Use the webhook's JSON `cardId` to identify the board card and `request` as the task brief. For repository work, use a dedicated worktree from a separate source clone. Never read or write the Obsidian vault or the live `~/command-center` checkout. If you open a pull request, include the exact `prMarker` value on its own line in the PR body. Report the result in this Orca chat.

2. Use **Copy URL** on the automation card and set `ORCA_AIFRED_JR_WEBHOOK_URL` in the board server's private `.env.local` (see [.env.local.example](.env.local.example)). If the copied URL doesn't include the key, set `ORCA_AIFRED_JR_WEBHOOK_KEY` to the **Header key** from the Orca card (just the key, without `Bearer`). Command Center sends it as `Authorization: Bearer <key>`; no signing secret is needed. If the URL already includes its key, you can leave the separate key blank. Keep both values private, then restart Command Center (see [Mac mini setup](SETUP.md)).
3. Assign a card to **Aifred Jr (Orca)**, write its request, and click **Run**. A queued call puts the card in **Waiting**; it doesn't mean the bot has finished. The Orca call ID is in the saved run. Aifred Jr is never picked by Auto.

To link and track a pull request automatically, the board needs the Notion **Pull Request** URL property, `GITHUB_TOKEN`, and `GITHUB_PR_SEARCH_OWNER`. The existing poller links the matching PR and moves the card to Done once it merges. Results without a PR are in Orca and won't automatically complete the card.

## Agent Ops (`/agents`)

A read-only view of each agent's skills, scheduled automations and current work, collected on the server from
Hermes (skills and cron), Claude Code, Codex and Orca skill folders, launchd, crontab, Command Center's own loops
and runs, and the board. Anything it can't observe shows as unknown or "not observable yet", never healthy. The
defaults suit the Mac mini; override them with an `agentOps` block in the config (`AgentOpsConfig` in
`src/lib/types.ts`).

Agents that run elsewhere publish a sanitized `<agent>.json` to
`~/.local/share/command-center/agent-status/`; the format is at the top of `src/lib/agent-ops/status-feed.ts`.

## Layout

| Path | What |
|---|---|
| `config/command-center.example.json` | Categories, targets, title rules, weather, skill buttons, board settings. Copy to `command-center.json` (gitignored) |
| `.env.local.example` | Environment variable template for Google, Notion, GitHub PR sync, and board automation |
| `src/app/` | App Router pages (`/`, `/day`, `/board`, `/roadmap`), PWA manifest, and `/api/*` routes |
| `src/lib/analysis.ts` | Categorizer + minute-level week analysis |
| `src/lib/dashboard.ts`, `src/lib/day.ts`, `src/lib/wins.ts` | Week and day page payloads, plus daily Wins log |
| `src/lib/summary.ts` | Plain-text summary for agents (`/api/summary`) |
| `src/lib/alerts.ts`, `imessage.ts`, `standup.ts`, `src/instrumentation.ts` | Drift alerts, iMessage sender, standup digest, and background timers (`/api/alerts`, `npm run alerts:preview`) |
| `hermes/command-center/SKILL.md` | Skill that lets Hermes answer time questions from the dashboard's numbers |
| `hermes/board-orchestrator/SKILL.md` | aifred's skill and heartbeat commands for routing eligible board cards |
| `src/lib/calendar/` | Google Calendar source (cached 90 s) and the fixture source |
| `src/lib/board.ts`, `board-*.ts`, `cycles.ts`, `roadmap.ts`, `notion.ts`, `apps.ts` | Board, cycles, insights, templates, roadmap, Notion tasks, and sheet applications |
| `src/lib/agents.ts`, `agent-worktrees.ts`, `github-pr.ts` | Local/remote agent runs, isolated Git worktrees, and linked PR sync |
| `src/lib/google/` | Read-only token handling, Sheets write-back |
| `src/components/` | UI and hand-rolled SVG charts |
| `scripts/` | OAuth, validation, preview CLIs, and `node:test` suites |
| `deploy/` | Mac mini deploy, auto-update, git preflight scripts, and LaunchAgents |

Built with Next.js 16, React 19, and TypeScript. No database: calendar data is computed in memory per request, while
local card activity, wins, and agent run logs are stored as files.
