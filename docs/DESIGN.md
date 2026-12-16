# Command Center: Design Spec

*Drafted 2026-12-06 from an interview about how I actually spend my week. Written in the second person, to me.*

## The one rule

**Zero manual upkeep.** Your Obsidian command center died from manual upkeep, and so did the
`Calendar Analysis` tab: the 11/23 and 11/30 columns are empty. Every number on this dashboard
is *derived* from something you already do anyway: logging your day in Google Calendar,
wearing a Whoop, keeping the Apps tab. When the dashboard needs something from you, it shows
up as a small inbox ("2 events unsorted, assign a category?"), never as a form to fill in.

Second rule: **it has to look good.** That's the other reason Obsidian died.

## Where it lives

| | |
|---|---|
| Host | Mac mini (always on, already runs Hermes + the Whoop webhook) |
| Access | Tailscale, e.g. `https://mac-mini.<tailnet>.ts.net`, a pinned browser tab on the MacBook, also works on your phone |
| Refresh | Calendar polled every 2 min (plus Google push notifications later); page updates live, no reload |

## Screen layout (one page, top to bottom = most to least glanced)

### 0. Today *(added 2026-12-06)*
A short card at the very top. It answers "how am I doing and what's next?" before you scroll.
- **Last night:** bedtime vs. the 12:45 AM plan and hours slept. Recovery % joins it in phase 2.
- **Today:** what's on the calendar, and which targets today has to move. For example, "Job is 6h behind pace;
  today has 3h of job blocks planned."
- **Yesterday's leaks:** hours of Break, Gaming and scrolling yesterday, against their daily share of the limit.
- **Due:** job follow-ups and interviews in the next 48h (phase 3).
- **Focus line** *(optional)*: two sentences written by the morning-brief action (see §5), shown once it has run.

The numbers are computed live by the dashboard from data it already has, so they are never stale and cost
nothing. Only the focus line comes from an agent, and the card works without it. Hermes can send the same
text to Telegram from its existing cron.

### 1. Hero: this week vs. Ideal Schedule *(your pick for "biggest thing")*
- One row per category from your Calendar Analysis tab: **actual hours, a bar against your
  Ideal Schedule target, and a 10-week sparkline.**
- Job (30h) expands into Apps / Networking / Behavioral / Interview Prep / Community / Side Projects.
- Targets come in two kinds: **goals** (Job, Sleep, Lift, BJJ, Read: under target is bad) and **limits**
  (Gaming, Break, Unaccounted: over target is bad). Status shows as an icon + label, never just color.
- **Pace marker:** midweek, a tick shows where you *should* be by now (e.g. Wed noon = 36% of target),
  so "behind" means something before Sunday.
- The headline number is Job hours (e.g. **33.7 / 30h**), since that's the thing you're optimizing right now.

### 2. The week, in your colors
- A 7-day × 24-hour strip in your exact Google Calendar colors, with a "now" line. Your calendar habit,
  zoomed out to the whole week at once.
- Hover any block to see its title, time and category.

### 3. Sleep + recovery
- **Bedtime drift:** your recurring Sleep event is planned for 12:45 AM, and you actually went to bed around 2:00 AM.
  This chart shows the gap night by night.
- Sleep duration per night (from the Sleep events your webhook already writes).
- **Phase 2, Whoop API:** recovery %, HRV, RHR, day strain, plus **correlations** against your calendar:
  recovery vs. bedtime, vs. late gaming, vs. Lift/BJJ days. Shown as plain-English findings
  ("On nights you game past midnight, next-day recovery averages 14 pts lower"), backed by a scatter plot.

### 4. Job pipeline (Kanban, from the Apps tab)
- Columns: **Applied (≤30d) → Screen → Interviewing → Offer**, plus collapsed **Ghosted** (Pending >30d,
  auto-moved) and **Closed** (Rejected/Denied/Filled).
- The sheet stays the source of truth: dragging a card writes `Status` + `Update` back to the row.
- "Next action" chips with dates (e.g. **Acme: HM interview Tue 12/8**) are surfaced at the top.
- Apps-per-week trend vs. your weekly goal (from the Goals Sheet).

### 5. Agent actions (skill buttons) *(replaces the agent Kanban, 2026-12-06)*
A row of one-click buttons. Each one runs a named job in the background on the mini, and its result
opens in a panel when it's done. This is less to build than a Kanban and more likely to get used. A Kanban
only pays off once many agent tasks are in flight at once, so it can come back if that ever happens.

**How it works**
- **Actions are named and fixed.** They live in `config/actions.json`: label, agent, prompt (or Claude Code
  skill), the tools that agent may use, optional schedule, and optional inputs (e.g. which interview).
  The dashboard can only start these actions. It never takes a free-form command, and there is no web terminal.
  Over Tailscale, either of those would give every device on the tailnet a shell on the mini.
- **Runner:** Claude Code headless on the mini (`claude -p` / Agent SDK), one run at a time, each limited to
  its action's allowed tools and working folder. Runs are recorded in SQLite: queued → running → done /
  failed / **needs review**.
- **Hermes** actions are handed off through the channel it already uses (Telegram/Discord or its cron). The run
  tracks status from Hermes' reply. *(The adapter will be decided at build time, after checking what
  interface your Hermes install exposes.)*
- **Results** are saved as Markdown in one outputs folder (`<date>-<action>.md`). Agents write them and you
  never maintain them, which keeps the zero-upkeep rule. The panel lists the most recent first. The folder
  could be your notes vault so results are also searchable in Obsidian (to be decided).
- **Scheduled runs** use the same actions: the morning brief before your usual wake time, the weekly review on
  Sunday, and an interview brief created automatically 48h before any interview event on your calendar.
- **Nothing outward-facing** (emails, LinkedIn messages, applications) is sent by an agent. Those arrive as
  drafts marked **needs review**.

**First actions.** Picked from what your calendar shows you doing every week:

| Action | Agent | When | Output |
|---|---|---|---|
| Morning brief | Claude Code | Daily, before wake time | The Today card's focus line + a short brief |
| Plan tomorrow | Claude Code | Button | Suggested blocks against this week's gaps (you add them to Calendar) |
| Weekly review | Claude Code | Sunday + button | Week summary next to the Sunday-mode numbers |
| Find new roles | Claude Code | Button | Up to 10 roles, appended to the Apps tab as `Pending` after you review them |
| Interview brief | Claude Code | 48h before an interview event + button | Company, role, likely questions, your talking points |
| Follow-up drafts | Claude Code | Button | Drafts for apps with no reply in 7+ days (needs review) |
| Hand to Hermes | Hermes | Button | Any of the above, routed through Hermes instead |

More actions come from the same place: recurring events on your calendar are the candidates for automation.
Calendar Analysis is already handled by Sunday mode.

### Day view (`/day`) *(built 2026-12-06)*
A second page for the questions the week can't answer: "where did today go?" and "what does today need?"
Use the Week | Day switch, or click a weekday in the week strip.
- **Hero:** hours logged so far against hours elapsed, with unlogged time and still-planned time.
- **What today needs:** each target's remaining weekly hours ÷ the days left this week, so a slow Monday raises
  Tuesday's number. Goals show *needed today*. Limits show *today's share* of what's left. Statuses: Met / On track (planned
  covers it) / Short Xh.
- **vs. usual:** each category against the same weekday over the last 4 weeks (up to the same time of day, when viewing today).
- **The day in your colors:** a 24h strip (logged solid, planned faded, unlogged gaps hatched, now-line), then the day as a list.
- **Unlogged gaps** of 15+ min are listed, so you can add them while you still remember. **Rest of today** comes from the calendar.
- Works on a phone width (the bar column drops out and the numbers and statuses stay).
- The Today card (§0) becomes the short version of this page on the week view and links here.

### 6. Sunday mode (Weekly Review)
- Your Sunday ritual already exists (Weekly Review → Calendar Analysis → Plan Week). The dashboard
  pre-fills it: hours vs. targets, top 3 distractions, top 3 friends, notable events, and Big 3 goal progress.
- **It writes the week's column back into the `Calendar Analysis` tab automatically**, so the
  spreadsheet history you've built since 9/28 keeps growing with no effort.

## Board tab *(decided 2026-12-08, replaces §4 and the board half of §5)*
One Kanban board for everything I'm tracking, so Notion, the Apps sheet and agent status don't need their own
windows. It's a third tab next to Week and Day.

**Sources (each stays the source of truth; the board reads and writes back)**
- **Tasks:** Notion `To-Do's Kanban` (its data source id goes in `config/command-center.json`). Today it has Name, Status
  (To-Do's / In progress / Done), Project (Job Search, Vault / AI, Side Projects, Personal), Assign, Completed.
- **Projects:** a new small Notion `Projects` database: name, color, area (the Project values plus Portfolio), active or
  paused, link to repo or vault note. Each task relates to one project. Filter chips and card colors come from it, and
  paused projects drop off the chips. Parallel side projects (Command Center, Nightshift, portfolio site, ...) are each a row.
- **Applications:** the `Apps` tab of the Job Search Tracker sheet (needs a token with the Sheets scope).
- **Agents:** cards in the same Notion database with an `Agent` field (Claude Code or Hermes), plus runs the board starts.

**Shared columns:** Backlog → This week → In progress → Waiting / Needs review → Done. Each source maps onto them:
To-Do's = Backlog, Interviewing = In progress, Pending > 30 days = Waiting, an agent that finished = Needs review, and so on.
Notion's Status options get the missing columns added.

**Filters:** All, then a chip per area and per active project (in its color), plus Applications and Agents. Clicking
Side Projects shows only side-project cards; clicking one project narrows to it.

**Agent cards:** you write the request and pick the agent on the card. Nothing starts until you press **Run**.
Then the card moves Running → Needs review → Done, and the result is saved as Markdown and linked from the card.
Local Command Center repository cards run in a separate Git worktree per run; see [Setup](../SETUP.md#5-board-tab-notion-once-on-the-mini).
For other cards, Claude Code runs headless in the vault and Aifred gets the card through the Hermes API.
Nightshift builds and skill-button runs show up as cards too. Agents never send anything outward-facing (that rule
from §5 stands).

**Needs before building:** a Notion integration token on the mini with `To-Do's Kanban` and `Projects`
shared to it; OK to add the Projects database, the new Status options and the `Agent` field in Notion.

## Jarvis layer *(added 2026-12-06)*
The dashboard *knows*. These three make it act like Jarvis: it **speaks up on its own**, **remembers people**,
and **keeps a long-term memory you never write**. None of them needs a new data source or any upkeep from you,
and all of it stays on the mini.

### J0. Hermes reads the dashboard *(built 2026-12-09)*
Hermes can already read the raw calendar, which is enough for "what's on tomorrow?". Questions about the numbers
("job hours this week?", "on pace for BJJ?", "doomscroll Tuesday?") depend on the dashboard's categories,
overlap rule, gaps and targets, so Hermes reads those instead of re-deriving them. That way Discord and the
dashboard always agree.
- `GET /api/summary` (today + this week), `?date=` (a day + its week), `?week=` (one week): plain text, about
  1–1.5k tokens, read-only. Hermes calls it at `http://127.0.0.1:4321` on the mini.
- `hermes/command-center/SKILL.md` tells Hermes when to use it and how to answer (number first, no lecturing).
- The JSON behind the pages (`/api/dashboard`, `/api/day`) is there too, if an agent ever needs more.

### J1. Daily note (the memory everything else reads)
- Every night, after your usual bedtime (e.g. 4 AM), the mini writes `daily/YYYY-MM-DD.md` into the vault.
  It contains:
  - hours by category and against the weekly targets
  - sleep (bed, wake, hours; recovery once Whoop is in)
  - who you saw (from J2)
  - job pipeline changes
  - alerts that fired, and agent runs and their results
  - a short timeline of the day
- The numbers also go in front-matter (`job: 4.5`, `sleep: 7.2`, ...), so Obsidian queries and agents can read
  them without parsing prose.
- **Generated, never maintained.** It writes a missing day once and fills in days the mini was off. It never
  overwrites a note you've edited. Anything you add under `## Notes` is yours.
- This is what the morning brief, Weekly review and later "ask me anything" read, instead of re-pulling raw
  calendar data. After a few months it's a real memory of your life.

### J2. People memory
- **Who:** names come from titles you already write (`call w Alex`, `Movie w Sam`,
  `Matcha with Sam/Alex`), using the same parser that picks your weekly top-3 friends. The people list also
  draws on your Wispr Flow meeting notes, and on the Apps tab for work contacts.
- **Per person:** when you last saw them, how often you usually do, hours together this month, and friend vs.
  networking.
- **Drifting:** anyone whose time since you last saw them is over 1.5× your usual gap
  (*"Sam: 4 weeks; usually every 10 days"*). Shown in a small People panel, and in the Sunday review.
- **Before an event with a person** (1h ahead, through Hermes): the last time you saw them, and what you
  talked about (from Wispr Flow notes, if there are any). Work contacts also get their Apps row and role.
- **Aliases** in `config/people.json` (`Sam's` → Sam, `Alex P` → Alex). Unrecognized names go to the
  existing small inbox, never a form.

### J3. Drift alerts (Jarvis speaks up) *(built 2026-12-09, by iMessage)*
- Checked every 5 minutes by the server on the mini (`src/instrumentation.ts` → `src/lib/alerts.ts`) and sent as an
  iMessage through the mini's Messages app. Hermes isn't involved. Rules live in the `alerts` section of the config:
  - **Bedtime:** 30+ min past the planned bedtime (for up to 4h), with 15+ min of non-Sleep events since then and
    something logged in the last 30 min (*"It's 2 AM. Bed was planned for 12:45 AM. Since then: Gaming 1h 15m.
    Going now still gets you 8h by 10 AM."*). If nothing has been logged lately you're probably asleep, so it stays
    quiet. The Sleep event only arrives after you wake.
  - **Pace checkpoints** (Wed and Fri noon, firing within 3h so a restart doesn't skip them): goals 25%+ (and 1h+)
    behind pace that the rest of the week's calendar doesn't already cover, plus the next free 90+ min windows in
    waking hours (*"Friday check-in: Job is 7.1h behind pace (12.2 of 30h). Open: Today 3:30–6:30 PM."*).
  - **Limits:** a category or group at its daily cap (`"limits": { "gaming": 2, "doomscroll": 1 }`), only while you're
    still at it (logged in the last 30 min). During the bedtime window the bedtime message covers it.
- **Rare by design:** a weekly budget (5 pace + limit messages, bedtime excepted), quiet hours (pace and limit wait
  until 10 AM), and one message per rule per day (per checkpoint for pace). Mute with `"muted": ["bedtime"]` or
  `"limit:gaming"` in the config. Replying to the iMessage to mute isn't built: reading replies needs Full Disk Access
  for the server.
- **Tuning:** `npm run alerts:preview -- --sweep 2026-11-30 7` replays a past week and prints every message it would
  have sent. `/api/alerts` shows the settings, the log (`~/.config/command-center/alerts-log.json`) and what a check
  would do now (or `?at=2026-12-09T01:40`). On past weeks it sends ~1 bedtime nudge a night (your bedtime runs
  later than the plan) plus 2–5 others a week. If bedtime is too much, raise `bedtime.graceMin` or mute it.
- **Dashboard:** Drift Alerts on the Week view shows recent log entries and can snooze scheduled alerts for 24h.
- Alerts only inform. They never move, add or delete calendar events.

## Data sources

| Source | How | Status |
|---|---|---|
| Google Calendar | Calendar API (OAuth, read-only scope) | ✅ ready |
| Sleep | Sleep events in Calendar (your Whoop webhook writes them) | ✅ already flowing |
| Whoop recovery/HRV/strain | Whoop API v2 (OAuth), extend your existing webhook to store in SQLite | 🔜 Phase 2 |
| Job pipeline | Google Sheets API, `Apps` tab (two-way) | 🔜 Phase 3 |
| Targets, goals | `Calendar Analysis` (Ideal Schedule col) + `Goals Sheet` | 🔜 Phase 1/3 |
| Agent actions + runs | `config/actions.json` + local SQLite on the Mac mini; results as Markdown files | 🔜 Phase 4 |
| People | Names in calendar titles + Wispr Flow meeting notes + Apps tab contacts; `config/people.json` aliases | 🔜 Phase 5 |
| Daily notes | Generated Markdown in the vault (`daily/`), written by the mini | 🔜 Phase 5 |
| Alerts | `alerts` in the config → Messages app on the mini (iMessage); log as JSON in `~/.config/command-center/` | ✅ built |

## Categorization (replaces the manual backfill)

- Ordered title rules, first match wins (`rules.yaml`). For example, `Acme Prep` → Job · Interview Prep,
  `call w Alex` → Social, `GTA 6` → Gaming. The event's color is the fallback, but only for Google's original
  11 colors. The API reports no color for the newer ones (Eucalyptus, Mango, Cocoa, ...).
- Overlapping events are counted once (the most specific, i.e. shortest, event wins), the same rule
  you've been applying by hand.
- Gaps = **Unaccounted**.
- Prototype result: the rules sort **100% of this week's events** and match your sheet's categories.

## Tech

- **App:** Next.js (App Router) + TypeScript, Tailwind, hand-rolled SVG charts following the dataviz spec.
- **Store:** SQLite (Drizzle) for cached events, Whoop metrics, agent tasks and rule overrides.
- **Process:** one `launchd` service on the Mac mini; `tailscale serve` for HTTPS on the tailnet.
- **Secrets:** OAuth tokens in the macOS Keychain / `.env.local` on the mini only, nothing in the browser.

## Build phases (each one is usable on its own)

1. **Time** (built): Calendar → categorizer → Hero + week strip + sleep-from-calendar + Sunday auto-fill. *This alone replaces the Calendar Analysis chore.*
2. **Recovery + Today:** Whoop API + correlations, and the Today card (last night, today vs. pace, yesterday's leaks).
3. **Pipeline:** Apps tab Kanban, two-way. The Today card gains follow-ups and interviews due.
4. **Agents:** skill buttons + background runner + results panel, scheduled morning brief, Claude Code first, then the Hermes adapter.
5. **Jarvis:** drift alerts (built, by iMessage), then daily note → people memory. The daily note and People panel
   need only the calendar.

## Open questions (to settle at build time)
- ~~Your calendar's default color~~ Settled: Lift and BJJ are Eucalyptus, social is Mango (newer colors the API doesn't report), and the calendar's own color is `#828BC2`.
- Where agent results and daily notes live: a folder inside the notes vault, or a separate folder on the mini.
- Alert details: quiet hours, the weekly message budget, and which pace checkpoints you want.
- Hermes' handoff interface (bot API vs. CLI vs. shared queue file).
- Whether "Side Projects" should count toward the 30h Job target (your sheet currently counts them).
