# Command Center: setup

Phase 1 (time) runs on the **Mac mini**, and you open it as a pinned tab over **Tailscale**.

```
Google Calendar ──► Mac mini: next start (127.0.0.1:4321, launchd) ──► tailscale serve (tailnet-only HTTPS) ──► your tab
                         ▲ config/command-center.json (rules + targets)
```

## 1. Google sign-in (pick one)

**A. Its own sign-in (recommended: independent of Hermes)**
1. Google Cloud Console → create a project (or reuse one) → enable **Google Calendar API** and **Google Sheets API**.
2. *OAuth consent screen*: External, add yourself as a user. Then **Publish app → In production**.
   In "Testing" mode Google expires refresh tokens after 7 days. Unverified-but-published is fine for personal use
   (you'll click through an "unverified app" warning once).
3. *Credentials* → Create credentials → OAuth client ID → **Desktop app** → download the JSON.
   Keep OAuth downloads outside this checkout (for example, in `~/Downloads`).
4. On the machine that will run the server:
   ```bash
   npm run google-auth -- ~/Downloads/client_secret_XXXX.json
   ```
   This saves `~/.config/command-center/google-token.json` (mode 600).

**B. Reuse Hermes' existing Google sign-in** (what the mini uses now). Set `GOOGLE_TOKEN_PATH=~/.hermes/google_token.json`.
Command Center only *reads* that file (access tokens stay in memory), so it won't interfere with Hermes.
Hermes' token covers Calendar but **not Sheets**, so the Sunday *Write* to Calendar Analysis fails with
"insufficient authentication scopes". Switch to option A (or re-authorize Hermes with the `spreadsheets` scope) to enable it.

Scopes requested by option A: `calendar.readonly` (read events) and `spreadsheets` (Calendar Analysis write-back, and the Apps tab in phase 3).

## 2. Configure

```bash
cp .env.local.example .env.local                          # then set GOOGLE_TOKEN_PATH
cp config/command-center.example.json config/command-center.json   # then make the categories and rules yours
```
`config/command-center.json` is gitignored. Without it the app runs on the example config.
Without a token the app shows the saved calendar export in `fixtures/` (dev only; it's gitignored and never deployed).

Week and Day count applications directly from Google Sheets using the same `GOOGLE_TOKEN_PATH`
as Calendar Analysis and the board. No MCP server is needed. Use option A above if the mini's
current token lacks Sheets access, and sign in with an account that can open the Job Search Tracker.
The count only reads the sheet; the existing board and Calendar Analysis features also write to it.

Copy the example's `applications` block into the mini's `config/command-center.json` to select the
spreadsheet ID, tab and date column header for the metric. If omitted, the metric uses the existing
`sheet.spreadsheetId` and `board.apps.tab` with the `Applied` header. Use Sheets date cells so
counts are independent of the display locale. For text cells, use `YYYY-MM-DD` or `M/D/YYYY`
to keep historical counts unambiguous. For local development, set
`APPS_FIXTURE=fixtures/apps.json` to read synthetic rows instead of Google, for example
`[["Company","Applied"],["Example Co","2026-12-16"]]`.

## 3. Deploy to the mini (from the MacBook)

```bash
deploy/deploy-mini.sh
```
This copies the code (never `fixtures/` or `.env*.local`), runs `npm ci` + `next build` on the mini, and installs the
`local.command-center` LaunchAgent, which starts at login and restarts on crash. Logs go to `~/Library/Logs/command-center*.log`.

Changed only rules/targets? `deploy/deploy-mini.sh --no-build`. Config is re-read on every request.

### Auto-update on pushes to `main` (once, on the mini)

After this change lands on `main`, run the following as the logged-in Mac mini user. Use a
GitHub URL that the mini can fetch without an interactive prompt for subsequent updates.

```bash
setup="$(mktemp -d)"
git clone --depth 1 --branch main https://github.com/kurtluu/command-center.git "$setup"
"$setup/deploy/install-auto-update.sh"
```

For a different clone URL (for example, SSH), use it in the clone command and set `REPO_URL`
when running the installer. The installer converts the old rsynced `~/command-center` to a Git
checkout: it replaces tracked files with `main`, keeping the mini's `.env.local`,
`config/command-center.json`, and `fixtures/`. Back up any local edits to tracked files first.

While that user is logged in, the updater checks GitHub every minute and builds and restarts
Command Center when there is a new commit. No inbound connection or Tailscale change is needed.
See `~/Library/Logs/command-center-updater.log` and `~/Library/Logs/command-center-updater.err.log`
for results. After enabling it, stop using the MacBook rsync deploy so it cannot dirty the mini's
checkout; push tracked changes to `main` instead. To disable automatic updates without stopping
Command Center, run `~/command-center/deploy/install-auto-update.sh --uninstall` on the mini.

## 4. Tailscale (once, on the mini)

```bash
/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg --https=8444 http://127.0.0.1:4321
```
Then open **https://<your-mac>.<your-tailnet>.ts.net:8444** and pin the tab.
Use `serve`, **not** `funnel`. Funnel would put your calendar on the public internet.
**Don't use 8443:** on the mini that port is the public Funnel for the Whoop webhook, so anything served there is
public. 8444 is tailnet-only. Check with `tailscale serve status`. The dashboard's line should say "(tailnet only)".

## Daily use

- **Week | Day** switch in the header (or `w` / `d`). Click a weekday in the week strip to open that day.
- `←` / `→` move between weeks (or days on the day page), `t` jumps back to this week / today.
- The URL keeps the view (`/?week=2026-11-23`, `/day?date=2026-12-05`), so you can bookmark or share a specific week or day.
- The page refreshes every 2 minutes and whenever the tab gets focus.
- **A number looks wrong?** Hover the block in the week strip to see which category it landed in, then fix the rule
  in `config/command-center.json`. Rules are ordered regexes, and the first match wins.
- **Sunday:** *Preview* → *Write* fills that week's Calendar Analysis column. It writes empty cells only, so it never overwrites anything you typed.
- `npm run validate` re-checks the rules against weeks you logged by hand (`fixtures/sheet-hours.json`, gitignored).

## 5. Board tab: Notion (once, on the mini)

The Board reads and writes Notion's `To-Do's Kanban` and `Projects`. Without a token it shows sample cards.

1. notion.so/profile/integrations → New integration (internal) → copy the secret.
2. In Notion, open **To-Do's Kanban** and **Projects** → ••• → Connections → add the integration.
3. On the mini, add the secret to `~/command-center/.env.local` and restart:
   ```bash
   echo "NOTION_TOKEN=paste_secret_here" >> ~/command-center/.env.local
   launchctl kickstart -k gui/$(id -u)/local.command-center
   ```
4. For card priority and due dates, add two properties to **To-Do's Kanban**: `Priority` (Select: High, Medium, Low)
   and `Due` (Date). The This week column sorts by priority, then the earliest due date, then the earliest start,
   then the most recently changed.
5. For start and end times on cards, add a `Schedule` (Date) property to **To-Do's Kanban**. Turn on its End date
   (and Include time for times). Cards show it as `12/16 9 AM – 11:30 AM` or `12/16 – 12/18`.

Applications come from the `Apps` tab and need a Google token with the Sheets scope (see § 1); until then the
board says so and shows tasks only. For non-repository agent cards, Claude Code and Antigravity run in your notes
folder (`board.agents.vaultDir`), and Aifred uses the Hermes API on 127.0.0.1:8642 (key read from `~/.hermes/.env`).
Click-to-run Claude Code skills still run in the notes folder. Results are saved in
`~/.local/share/command-center/runs/`. Paths are in `config/command-center.json` under `board`.

**Command Center repository cards:** Add `Workspace: command-center` on its own line in the card request, or
list your Command Center Notion project page ID in `board.agents.repoProjectIds` to use a worktree for all its cards.
The board fetches `origin/main` and gives each local run a new `board/…` branch and worktree in
`~/command-center-worktrees` (override with `board.agents.worktreesDir`, outside the deployment checkout).
Git-backed auto-update deployments use the deployment checkout as the source. For a fresh rsync deployment
without Git metadata, clone Command Center separately and set `board.agents.repoDir` to that clone's path.
The agent runs, commits, pushes its own branch, and opens a GitHub pull request against `main` from there; it must
not use the live checkout or merge the PR. Once you merge the PR, `local.command-center-updater` deploys `main` within
a minute. On the mini, configure Git author identity (`git config --global user.name` and `user.email`), sign in with
`gh auth login && gh auth setup-git` so `git push` and `gh pr create` work without interactive prompts, and verify
everything with `~/command-center/deploy/check-agent-git.sh`. For Aifred repository
runs, install a Hermes CLI that supports `chat --query-file -` and use a local terminal backend with no fixed
terminal working directory in the CLI's Hermes configuration. The launcher defaults to `hermes` on the
mini's PATH; override the command with `board.agents.hermes.cli.command` and optional CLI arguments with
`board.agents.hermes.cli.args`. Aifred repository runs must launch directly, not over SSH, so the board can
stop the process on cancellation. Claude Code and Antigravity can use SSH to the same mini.

At the end of a successful run, the board removes the worktree only if it is clean (including ignored files)
and either has no commits beyond its starting point or its tip is on the matching remote branch. It keeps the
branch and leaves failed, cancelled, interrupted, dirty, and unpushed worktrees for recovery. The run result
lists the worktree path if it was kept. A rerun gets a fresh branch; recover retained work before removing its
worktree manually.

The board displays and writes **Aifred** for the Hermes runner; existing Notion cards assigned to
**Hermes** still run through the same `board.agents.hermes` configuration.

Set `board.agentModels` in `config/command-center.json` to show the actual LLM in each dropdown label.
Use the keys `"Claude Code"`, `"Antigravity"`, `"Aifred"`, and `"Linus"`, with model names as string values.
These are display labels only; they don't change the model used by a runner. Leave unknown models unset
to show **Model not set**. **Auto** routes to an agent and doesn't have a model of its own.

Open a card to add a comment and view its activity history. Command Center keeps comments, status changes it
makes, and agent results in the mini's local `fixtures/card-activity/` directory; keep it when migrating the board.
It doesn't backfill earlier activity or track edits made directly in Notion or Sheets.

The board reuses an `Application ID` column in the Apps sheet, or adds one and fills in missing IDs.
When sorting a range, include that column so IDs move with their rows. When copying a row for a new
application, leave the copied ID blank. If a card with an ID has no history, the board can adopt its
older activity when the old key matches just one current row.

To send an agent card to Linus, copy the HTTPS webhook URL and secret from the
[Linus automation settings](https://app.devin.ai/automations/27aff9b3865b4b4d894e253f00aae74e)
into `EMMY_WEBHOOK_URL` and `EMMY_WEBHOOK_SECRET` in the mini's gitignored
`~/command-center/.env.local`, then restart the service. Select **Linus** (or **Auto** to let Linus pick the agent)
when creating a card and press **Run** to send it. After Devin accepts it, the card
moves to **Waiting** with a dispatch confirmation; results come back via Linus,
not through the board. Existing Notion cards assigned to Emmy display as Linus
and use the same webhook.

For **Auto** cards, the webhook payload sets `routing: "auto"`, `requested_agent: "Auto"`,
and `available_agents`, and tells Linus to pick between Aifred, Claude Code, Antigravity,
or Linus.

### aifred's board heartbeat (once, on the mini)

By default the production server no longer automatically sends cards to Linus. aifred's Hermes
session wakes every 30 minutes after you activate its heartbeat, reads eligible **This week** + **Auto**
cards, and decides which to dispatch to which agent. Nothing starts just because you deploy.

1. On the mini, add a dedicated credential to the gitignored `~/command-center/.env.local` (once), then
   restart Command Center. Remove `BOARD_AUTO_RUN=off` if it was previously set.
   ```bash
   printf '\nBOARD_HEARTBEAT_SECRET=%s\n' "$(openssl rand -hex 32)" >> ~/command-center/.env.local
   launchctl kickstart -k gui/$(id -u)/local.command-center
   ```
2. Copy `hermes/board-orchestrator/` to the skills directory for aifred's Hermes installation on the mini
   (usually `~/.hermes/skills/` for the default profile). The skill uses the local heartbeat helper, so no
   key needs to be pasted into Hermes chat. If aifred should route work to itself, make sure
   `board.agents.hermes` in `config/command-center.json` points to aifred's gateway and its matching key file.
3. Activate the 30-minute heartbeat in aifred's chat using the command in the
   [board-orchestrator skill](hermes/board-orchestrator/SKILL.md#start-the-heartbeat-in-aifreds-session).
   Use `/loop status` (older Hermes: `/heartbeat status`) to check that it is scheduled.

The heartbeat API is `GET /api/board/heartbeat` (candidates and configured agents) and
`POST /api/board/heartbeat` (JSON `{ "id": "<notion-card-id>", "agent": "Aifred", "version": "<from GET>" }`).
The legacy `Hermes` spelling is still accepted. Both require
`Authorization: Bearer <BOARD_HEARTBEAT_SECRET>`. Keep this endpoint private; it does not need
a Funnel route. The server rejects changed or ineligible cards and records each automatic claim in
`fixtures/card-activity/` (or `COMMAND_CENTER_ACTIVITY_DIR`) before running it. It won't automatically
retry a claimed card, including after a restart; use **Run** to retry manually.

Set `BOARD_ORCHESTRATOR=linus` and restart to restore the old startup/30-minute server check that
sends new **This week** + **Auto** cards to Linus for routing. `BOARD_ORCHESTRATOR=off` or the legacy
`BOARD_AUTO_RUN=off` disables all automatic dispatch. Neither setting changes the manual **Run** button.

### Board dispatch API (let Linus route cards to local agents)

`POST /api/board/dispatch` lets Linus reassign a board card's agent and trigger its **Run** on the Mac mini.

1. Generate a random secret and add it only to the mini's gitignored `~/command-center/.env.local` (never commit it):
   ```bash
   echo "BOARD_API_SECRET=$(openssl rand -hex 32)" >> ~/command-center/.env.local
   launchctl kickstart -k gui/$(id -u)/local.command-center
   ```
   Store the same secret in Linus's Devin secrets. If `BOARD_API_SECRET` is unset, the endpoint returns `503`.
2. Authenticate every request with `Authorization: Bearer <BOARD_API_SECRET>` (or `X-Board-Api-Secret: <BOARD_API_SECRET>`).
   Missing or invalid credentials return `401`.
3. Send a JSON body:
   ```json
   {
     "id": "<notion-card-id>",
     "agent": "Aifred",
     "run": true
   }
   ```
   - `id` (or `card_id`): the board card's Notion page ID (the same `card_id` sent in the webhook payload).
   - `agent`: one of `Aifred` (or legacy `Hermes`), `Claude` (or `Claude Code`), `Antigravity`, or `Linus` (case-insensitive). `Auto` is rejected here.
   - `run` (optional boolean): whether to trigger **Run** after setting the agent. Defaults to `true` for local agents (`Aifred`, `Claude Code`, `Antigravity`) and `false` for `Linus` so Linus can claim a card without re-triggering its own webhook.
4. Response (`200 OK`):
   ```json
   { "ok": true, "id": "<notion-card-id>", "agent": "Aifred", "started": true }
   ```
   Example:
   ```bash
   curl -X POST http://127.0.0.1:4321/api/board/dispatch \
     -H "Authorization: Bearer $BOARD_API_SECRET" \
     -H "Content-Type: application/json" \
     -d '{"id":"<notion-card-id>","agent":"Claude"}'
   ```

To mark a shipped card Done without changing its agent or starting a run, send
`{"id":"<notion-card-id>","status":"done","completed_at":"2026-12-15T23:42:26Z"}`.
You can use `title` instead of `id` if exactly one task has that exact title.
Send a past or current ISO timestamp with a time zone. The UTC date goes into Notion's
`Completed` property; the full timestamp appears in card activity. For a card already
Done, this corrects its completion date and activity timestamp. Identical retries do not write again.
If the title does not identify exactly one task, the API returns `400` with
`candidates: [{id, title, status}]` for exact duplicates or up to ten near matches.
Use the confirmed card's `id` to retry. If the selected card has an active agent run,
the API returns `409` without changing the card.

If Linus reaches the mini from outside your tailnet, expose only `/api/board/dispatch` through a reverse proxy — do not put the full dashboard on Tailscale Funnel.

### Move cards to Done when their pull request merges

1. Add a URL property named `Pull Request` to **To-Do's Kanban** in Notion.
2. On the mini, set `GITHUB_TOKEN` in `~/command-center/.env.local` to a GitHub token
   with read-only **Pull requests** permission for the repositories being tracked,
   and set `GITHUB_PR_SEARCH_OWNER=kurtluu` (or the GitHub user/organization that owns
   the target repositories). Restart the service as above.

For new Linus runs and local repository agent runs, the run prompt includes a `pull_request_marker`
(`Card: ccpr…`) and asks the agent to copy it verbatim onto its own line in the PR body. The board
fills `Pull Request` when it finds one matching PR, without the agent writing to Notion. PRs opened
from runs dispatched before this feature have no marker; link those manually in Notion if needed.

The production server checks linked **Waiting / Needs review** cards every five minutes,
even when the board is closed. It only moves a card when GitHub confirms its PR merged;
open, closed-but-unmerged, or inaccessible PRs leave the card where it is.
No inbound webhook or Tailscale change is needed.

**Notes folder inside ~/Documents, ~/Desktop or iCloud Drive?** macOS doesn't let a background service open
those folders, so a Claude Code run hangs before it starts. Either give the service's `node` Full Disk Access
(System Settings → Privacy & Security, on the mini's screen), or have it start Claude Code over SSH to itself,
which uses the disk access Remote Login already has. For SSH, once on the mini:

```bash
ssh-keygen -q -t ed25519 -N "" -C "command-center agents" -f ~/.ssh/cc_agents
echo "from=\"127.0.0.1,::1\",restrict $(cat ~/.ssh/cc_agents.pub)" >> ~/.ssh/authorized_keys
ssh-keyscan -t ed25519 127.0.0.1 >> ~/.ssh/known_hosts
```

then add `"ssh": { "host": "127.0.0.1", "identity": "~/.ssh/cc_agents" }` to `board.agents.claude`. The key only
works from the mini itself, with no terminal or port forwarding.

## 6. Let Hermes read it (once, on the mini)

Hermes can answer time questions in Discord or Telegram from the dashboard's numbers, using
`http://127.0.0.1:4321/api/summary` (plain text, read-only). Give it the skill in `hermes/command-center/SKILL.md`:
copy that folder into Hermes' skills folder on the mini (usually `~/.hermes/skills/`), or send Hermes the file and
ask it to save it as a skill. To check, ask it "how many job hours this week?". The answer should match the dashboard.

## 7. Drift alerts by iMessage (once, on the mini)

The server checks every 5 minutes and texts you when the day drifts (see `docs/DESIGN.md` § J3). It sends through
the **Messages app on the mini**, so that Mac must be signed in to iMessage. Ideally it uses its own Apple ID
(not yours), so the texts arrive like any other message and buzz your phone.

1. In `config/command-center.json`, set `alerts.imessage.to` to your phone number (`+15551234567`) or Apple ID email.
   Empty means dry run: alerts are logged but not sent. Tune the rest of `alerts` (caps, quiet hours, checkpoints)
   to taste. `npm run alerts:preview -- --sweep 2026-11-30 7` shows what a past week would have sent.
2. If auto-update is enabled, edit that local config on the mini rather than redeploying from the MacBook.
   Otherwise, deploy as above (`deploy/deploy-mini.sh --no-build` if only the config changed).
3. Send a test **on the mini** while you can see its screen (Screen Sharing works):
   ```bash
   curl -X POST http://127.0.0.1:4321/api/alerts/test
   ```
   The first time, macOS asks whether **node** may control **Messages**. Click **Allow**. If the curl times out,
   the prompt is waiting. Allow it and run the curl again. It appears afterwards under System Settings → Privacy &
   Security → Automation.
4. Open **Drift Alerts** on the Week dashboard for recent history. **Snooze for 24h** pauses scheduled
   alerts on the mini; **Resume alerts** ends the pause early. Rule-specific mutes in the config still apply.
   Check `http://127.0.0.1:4321/api/alerts` for the settings, recent log, and what a check would do now.

Alerts run only in the production server (`next start`). `next dev` leaves them off unless `ALERTS=on`, and
`ALERTS=off` turns them off in production too.

With alerts configured, the morning standup sends one iMessage if there are stalled cards, starting at 09:00
in the configured time zone. It can catch up until noon after a restart. It respects snooze and mutes but
does not wait for quiet hours to end or count toward the weekly budget. Set `alerts.standup` to `false` to
disable scheduled delivery. Run `npm run standup:preview` or request `GET /api/board/standup` to preview
the digest without sending or changing any cards.
