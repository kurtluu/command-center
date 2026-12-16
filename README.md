# Command Center

A personal dashboard built on the calendar you already log your life in. Every number comes from Google Calendar,
so there's nothing to keep up by hand. It runs on an always-on Mac and opens as a pinned tab over Tailscale.

*Screenshots use the example config and a made-up calendar.*

**Week:** this week against your ideal schedule, with pace markers, 10-week sparklines, sleep, and what's next.

![Week view](docs/screenshots/week.jpg)

**Day:** where today went, what today needs to keep each weekly target on pace, and the gaps you haven't logged.

![Day view](docs/screenshots/day.jpg)

**Board:** one Kanban for Notion tasks, job applications from a Google Sheet, and agent cards that run Claude Code
or Hermes when you press Run. [aifred's 30-minute Hermes heartbeat](SETUP.md#aifreds-board-heartbeat-once-on-the-mini)
can route new **This week** + **Auto** cards to the right agent.

![Board view](docs/screenshots/board.jpg)

## What it does

- **Week** (`/`): actual vs. target hours per category (goals and limits), a pace marker midweek, a 7 × 24h strip in
  your Google Calendar colors, bedtime drift and hours slept, the next 36 hours, and a Sunday review that can fill a
  weekly column in a Google Sheet
- **Day** (`/day`): hours logged so far, what each target needs today, a 24h timeline with unlogged gaps hatched,
  and each category against a usual day of the same weekday
- **Board** (`/board`): shared columns (Backlog → This week → In progress → Waiting / Needs review → Done), filter
  chips per area and per project, drag to move (writes back to Notion or the sheet), and agent cards whose results
  are saved as Markdown
- **Drift alerts** by iMessage, from the server on the Mac: past your planned bedtime and still up, behind pace on a
  goal at midweek checkpoints, or at a daily cap (e.g. 2h of gaming). Rare by design (weekly budget, quiet hours)
- Weather (Open-Meteo, no key) and a row of buttons that copy Claude Code slash commands
- Frosted-glass cards over a wallpaper, light and dark mode, works on a phone

Events are sorted into categories by ordered title rules (regexes, first match wins). Overlapping events count once
(the shortest wins), and gaps count as Unaccounted.

## Run it

```bash
npm install
cp config/command-center.example.json config/command-center.json   # optional: make it yours
npm run dev          # http://localhost:4321
```

Without a Google sign-in, the Week and Day views read a calendar export from `fixtures/events.json` (Google Calendar
API event resources, gitignored), and the Board shows sample cards. Google sign-in, Notion, deploying to a Mac mini
and Tailscale are in **[SETUP.md](SETUP.md)**. Design notes are in [docs/DESIGN.md](docs/DESIGN.md).

```bash
npm run typecheck
npm run lint
npm run validate     # your rules vs. weeks you logged by hand (fixtures/sheet-hours.json)
```

## Layout

| Path | What |
|---|---|
| `config/command-center.example.json` | Categories, targets, title rules, weather, skill buttons, board settings. Copy to `command-center.json` (gitignored) |
| `src/lib/analysis.ts` | Categorizer + minute-level week analysis |
| `src/lib/dashboard.ts`, `src/lib/day.ts` | Week and day page payloads |
| `src/lib/summary.ts` | Plain-text summary for agents (`/api/summary`) |
| `src/lib/alerts.ts`, `imessage.ts`, `src/instrumentation.ts` | Drift alerts: rules, iMessage sender, the 5-minute check (`/api/alerts`, `npm run alerts:preview`) |
| `hermes/command-center/SKILL.md` | Skill that lets Hermes answer time questions from the dashboard's numbers |
| `hermes/board-orchestrator/SKILL.md` | aifred's skill and heartbeat commands for routing eligible board cards |
| `src/lib/calendar/` | Google Calendar source (cached 90 s) and the fixture source |
| `src/lib/board.ts`, `notion.ts`, `apps.ts`, `agents.ts` | Board: Notion tasks, sheet applications, agent runs |
| `src/lib/google/` | Read-only token handling, Sheets write-back |
| `src/components/` | UI and hand-rolled SVG charts |
| `deploy/` | Mac mini deploy script + LaunchAgent |

Built with Next.js 16, React 19 and TypeScript. No database yet: every request reads the calendar and computes in memory.
