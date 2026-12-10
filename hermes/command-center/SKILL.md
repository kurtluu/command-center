---
name: command-center
description: Time stats from the Command Center dashboard (hours by category vs. weekly targets, pace, what today needs, sleep, distractions, unlogged gaps, top people by time spent). Use for any question about how time is being spent or how a day or week went. For plain schedule questions (what's on tomorrow, when is X) the calendar is enough.
---

# Command Center stats

The dashboard on this machine turns the Google Calendar into numbers: it sorts every event into a category with
the owner's own rules, counts overlapping events once (the shortest event wins), treats gaps as "Unaccounted",
and compares everything with the weekly targets in its config. **Use its numbers instead of adding up calendar
events yourself**, so your answers match the dashboard exactly.

## How to read it

Plain text, read-only, local to this machine:

```bash
curl -s http://127.0.0.1:4321/api/summary                   # today + this week
curl -s "http://127.0.0.1:4321/api/summary?date=2026-12-05" # that day + its week
curl -s "http://127.0.0.1:4321/api/summary?week=2026-11-23" # one week (any date in it)
```

Weeks run Monday–Sunday in the dashboard's configured time zone (shown in the output). Resolve "yesterday",
"last Tuesday", "last week" to a date first.

## What's in it

- **WEEK:** hours per category so far (`Job: 33.7h (target 30.0h) · On target · last week 8.5h`), with groups
  and their sub-categories, an insight line, sleep and bedtime averages against the plan, top distractions,
  and top people by time spent.
- **DAY:** hours logged against elapsed, last night's sleep, and for each category what today **needs** to keep
  the week on pace (`needs 2.2h today · Short 2.2h`), or for limits today's **share**. Plus a comparison with a
  usual same weekday, unlogged gaps of 15+ min, and the day's timeline.
- `data: saved sample` means the dashboard isn't reading the live calendar. Say so if it matters.

## How to answer

- Lead with the number, then one line of context (target, pace, vs. last week or a usual day).
  Example: "Job is at 33.7h this week, past the 30h target. Most of it is side projects (15h); Applications is 1.3 of 10h."
- Don't lecture. The targets are the owner's own. Report the facts, and suggest only when asked.
- If a number looks wrong, the fix is the event title or a rule in `config/command-center.json`. Never edit the
  calendar to make the numbers look better.
- If the request fails (connection refused), the dashboard service is down: point to `local.command-center`
  (`launchctl print gui/$(id -u)/local.command-center`, logs in `~/Library/Logs/command-center*.log`).
