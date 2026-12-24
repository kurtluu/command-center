import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { agentOpsConfig, buildSnapshot, collectSafely } from "../src/lib/agent-ops/index.ts";
import { classify, needsAttention, summarize } from "../src/lib/agent-ops/health.ts";
import { collectHermesCron, describeCron } from "../src/lib/agent-ops/hermes-cron.ts";
import { collectCrontab, collectLaunchd, nextCalendarRun, parsePlist, type Exec } from "../src/lib/agent-ops/launchd.ts";
import { cardItems, loopItems, runItems } from "../src/lib/agent-ops/local.ts";
import { errorSummary, safeRead, sanitize } from "../src/lib/agent-ops/safe.ts";
import { collectSkills, flagDuplicates, parseFrontmatter } from "../src/lib/agent-ops/skills.ts";
import { collectStatusFeeds, parseStatus } from "../src/lib/agent-ops/status-feed.ts";
import type { AppConfig } from "../src/lib/types.ts";

const NOW = Date.parse("2026-12-23T20:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (offset: number) => new Date(NOW + offset).toISOString();

function home(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "agent-ops-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
    return join(dir, path);
  };
  return { dir, put, guard: { home: dir, forbidden: ["~/notes"] } };
}

const skill = (name: string, body = "Do the thing.", extra = "") => `---\nname: ${name}\ndescription: Does ${name}\n${extra}---\n\n${body}\n`;

test("health covers healthy, warning, failing, disabled, unknown and running", () => {
  const base = { now: NOW, enabled: true, lastResult: "success" as const, lastRunAt: NOW - 30 * MIN, nextRunAt: NOW + 30 * MIN, intervalMs: HOUR };
  const health = (over: object) => classify({ ...base, ...over }).health;
  assert.equal(health({}), "healthy");
  assert.equal(health({ nextRunAt: NOW - 10 * MIN }), "warning"); // overdue inside the 30 min grace
  assert.equal(health({ nextRunAt: NOW - 31 * MIN }), "failing");
  assert.equal(health({ nextRunAt: null, lastRunAt: NOW - 3 * HOUR }), "failing");
  assert.equal(health({ lastResult: "failure" }), "failing");
  assert.equal(health({ serviceDown: "Service process is down" }), "failing");
  assert.equal(health({ stale: true }), "warning");
  assert.equal(health({ degraded: "Delivery failed" }), "warning");
  assert.equal(health({ enabled: false, lastResult: "failure" }), "disabled");
  assert.equal(health({ enabled: null }), "unknown");
  assert.equal(health({ lastResult: null }), "unknown");
  assert.equal(health({ nextRunAt: null, intervalMs: null }), "unknown");
  assert.equal(health({ running: true, lastResult: "failure" }), "running");
  assert.equal(health({ running: true, stale: true }), "warning");
  assert.equal(health({ alwaysOn: true, up: true }), "healthy");
});

test("text is sanitized before it can be rendered", () => {
  const dirty = "failed: OPENAI_API_KEY=sk-abc123456789 Authorization: Bearer abc.def-ghi token: \"hunter2hunter2\" "
    + "https://user:pw@example.com/x?key=zzz mail kurt@example.com +14155550100 at /Users/kurt/Documents/vault/life/private/diary.md";
  const clean = sanitize(dirty, 1000, "/Users/kurt");
  for (const secret of ["sk-abc", "abc.def", "hunter2", "user:pw", "key=zzz", "kurt@", "4155550100", "diary", "vault", "/Users/kurt"]) {
    assert.ok(!clean.includes(secret), `${secret} survived: ${clean}`);
  }
  assert.equal(sanitize("/home/someone/.hermes/logs/run.log"), "~/.hermes/logs/run.log");
  assert.equal(errorSummary("Traceback (most recent call last):\n  File \"a.py\"\nValueError: bad"), "ValueError: bad");
});

test("private folders and secret files are never read, even through a symlink", async t => {
  const { dir, put, guard } = home(t);
  put("notes/secret-skill/SKILL.md", skill("vaulted", "vault text"));
  put("Documents/x.md", "x");
  put(".hermes/.env", "A=1");
  mkdirSync(join(dir, "skills"));
  symlinkSync(join(dir, "notes/secret-skill"), join(dir, "skills/linked"));
  for (const path of ["notes/secret-skill/SKILL.md", "Documents/x.md", ".hermes/.env", "skills/linked/SKILL.md"]) {
    await assert.rejects(safeRead(join(dir, path), guard), /private or secret/);
  }
  const { sources, items } = await collectSkills({ agent: "Codex", path: join(dir, "skills") }, guard, NOW);
  assert.equal(items.length, 0);
  assert.match(sources[0].detail!, /1 private or unreadable/);
});

test("skills report parse state, missing files, duplicates and drift", async t => {
  const { dir, put, guard } = home(t);
  put("a/cat/same/SKILL.md", skill("same"));
  put("b/same/SKILL.md", skill("same"));
  put("a/moved/SKILL.md", skill("moved", "v1"));
  put("b/moved/SKILL.md", skill("moved", "v2"));
  put("a/refs/SKILL.md", skill("refs", "See [guide](references/guide.md) and `scripts/run.sh`.\n```\n[x](not/a.md)\n```", "version: 1.2\n"));
  put("a/refs/scripts/run.sh", "true");
  put("a/broken/SKILL.md", "---\nname: broken\nno closing fence\n");
  put("a/.archive/old/SKILL.md", skill("old"));
  const results = await Promise.all(["a", "b"].map(x => collectSkills({ agent: x, path: join(dir, x) }, guard, NOW)));
  const items = flagDuplicates(results.flatMap(r => r.items));
  const find = (name: string, agent = "a") => items.find(i => i.name === name && i.agent === agent)!;
  assert.equal(items.length, 6);
  assert.deepEqual([find("same").duplicate, find("same").drifted, find("same").health], [true, false, "warning"]);
  assert.deepEqual([find("moved", "b").drifted, find("moved", "b").health], [true, "warning"]);
  assert.equal(find("refs").parse, "missing-ref");
  assert.equal(find("refs").version, "1.2");
  assert.match(find("refs").reasons[0], /references\/guide\.md$/);
  assert.equal(find("broken").parse, "broken");
  assert.match(find("same").location!, /^~\/a\/cat\/same\/SKILL\.md$/);
  assert.deepEqual(needsAttention(items).map(i => i.name).sort(), ["broken", "moved", "moved", "refs"]);
  assert.equal(parseFrontmatter("---\nname: x\ndescription: >-\n  two\n  lines\n---\n").fields.description, "two lines");
  assert.equal((await collectSkills({ agent: "c", path: join(dir, "nope") }, guard, NOW)).sources[0].state, "not-found");
});

test("Hermes cron jobs are classified from the job store and run ledger", async t => {
  const { dir, put, guard } = home(t);
  const interval = { kind: "interval", minutes: 60 };
  const job = (id: string, over: object = {}) => ({ id, name: id, schedule: interval, enabled: true, last_status: "ok", last_run_at: iso(-30 * MIN), next_run_at: iso(30 * MIN), prompt: "private prompt", ...over });
  put("h/cron/jobs.json", JSON.stringify({ jobs: [
    job("ok"),
    job("late", { next_run_at: iso(-10 * MIN) }),
    job("missed", { next_run_at: iso(-5 * HOUR) }),
    job("error", { last_status: "error", last_error: "boom token=abc123secret", failure_streak: 3 }),
    job("paused", { enabled: false, state: "paused" }),
    job("new", { last_status: null, last_run_at: null }),
    job("busy", { fire_claim: { at: iso(-MIN) } }),
  ] }));
  put("h/cron/ticker_heartbeat", `${(NOW - MIN) / 1000} 42`);
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite" as string) as unknown as { DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void } };
  const db = new DatabaseSync(join(dir, "h/cron/executions.db"));
  db.exec("CREATE TABLE executions (job_id TEXT, status TEXT, claimed_at TEXT, started_at TEXT, finished_at TEXT, error TEXT)");
  db.exec(`INSERT INTO executions VALUES ('ok', 'completed', '${iso(-31 * MIN)}', '${iso(-31 * MIN)}', '${iso(-30 * MIN)}', NULL)`);
  db.close();

  const profile = { agent: "Scout", home: join(dir, "h") };
  const { sources, items } = await collectHermesCron(profile, guard, "America/Los_Angeles", NOW);
  assert.equal(sources[0].state, "ok");
  assert.deepEqual(Object.fromEntries(items.map(i => [i.name, i.health])), {
    ok: "healthy", late: "warning", missed: "failing", error: "failing", paused: "disabled", new: "unknown", busy: "running",
  });
  const ok = items.find(i => i.name === "ok")!;
  assert.deepEqual([ok.lastDurationMs, ok.history!.length, ok.timezone], [MIN, 1, "America/Los_Angeles"]);
  assert.equal(items.find(i => i.name === "error")!.error, "boom token=[redacted]");
  assert.ok(!JSON.stringify(items).includes("private prompt"));
  assert.equal(summarize(1, items).overdue, 2);

  put("h/cron/ticker_heartbeat", `${(NOW - HOUR) / 1000} 42`);
  const dead = await collectHermesCron(profile, guard, "UTC", NOW);
  assert.equal(dead.sources[0].state, "stale");
  assert.equal(dead.items.find(i => i.name === "ok")!.health, "failing");
  assert.equal(dead.items.find(i => i.name === "paused")!.health, "disabled");

  put("h/cron/jobs.json", "{not json");
  assert.deepEqual((await collectHermesCron(profile, guard, "UTC", NOW)).sources.map(s => [s.state, s.detail]), [["error", "jobs.json is not valid JSON"]]);
  assert.equal(describeCron("*/30 8-12 * * *"), "Every 30 min, hours 8-12");
  assert.equal(describeCron("0 9 * * 1-5"), "Weekdays at 09:00");
  assert.equal(ok.schedule, "Every hour");
});

test("launchd agents show service state, schedules and freshness without commands or environment", async t => {
  const { dir, put, guard } = home(t);
  const plist = (label: string, body: string) => put(`LaunchAgents/${label}.plist`,
    `<?xml version="1.0"?><!DOCTYPE plist><plist version="1.0"><dict><key>Label</key><string>${label}</string>`
    + `<key>EnvironmentVariables</key><dict><key>API_TOKEN</key><string>topsecretvalue</string></dict>${body}</dict></plist>`);
  plist("local.server", "<key>KeepAlive</key><true/>");
  plist("local.dead", "<key>KeepAlive</key><true/>");
  plist("local.poll", `<key>StartInterval</key><integer>60</integer><key>StandardOutPath</key><string>${dir}/poll.log</string>`);
  plist("local.nightly", "<key>StartCalendarInterval</key><dict><key>Hour</key><integer>2</integer><key>Minute</key><integer>0</integer></dict>");
  plist("local.failed", "<key>StartInterval</key><integer>60</integer>");
  plist("local.off", "<key>StartInterval</key><integer>60</integer>");
  plist("local.gone", "<key>StartInterval</key><integer>60</integer>");
  plist("com.apple.other", "");
  put("poll.log", "ran");
  utimesSync(join(dir, "poll.log"), new Date(NOW), new Date(NOW));
  const printed: Record<string, string> = {
    "local.server": "\tstate = running\n", "local.dead": "\tstate = not running\n\tlast exit code = 1\n",
    "local.poll": "\tstate = not running\n\tlast exit code = 0\n", "local.nightly": "\tstate = not running\n\tlast exit code = 0\n",
    "local.failed": "\tstate = not running\n\tlast exit code = 2\n",
  };
  const exec: Exec = async (_command, args) => {
    if (args[0] === "print-disabled") return { code: 0, stdout: "\t\"local.off\" => disabled\n", stderr: "" };
    const out = printed[args[1].split("/")[2]];
    return { code: out ? 0 : 113, stdout: out ?? "", stderr: "" };
  };
  const { items } = await collectLaunchd({ dir: join(dir, "LaunchAgents"), prefixes: ["local."], onDemand: [], owners: {}, timezone: "UTC", guard, exec, uid: 501, now: NOW });
  assert.deepEqual(Object.fromEntries(items.map(i => [i.name, i.health])), {
    "local.server": "healthy", "local.dead": "failing", "local.poll": "healthy", "local.nightly": "unknown",
    "local.failed": "failing", "local.off": "disabled", "local.gone": "failing",
  });
  assert.equal(items.find(i => i.name === "local.nightly")!.schedule, "Daily at 02:00");
  assert.ok(!JSON.stringify(items).includes("topsecretvalue"));
  const noLaunchctl = await collectLaunchd({ dir: join(dir, "LaunchAgents"), prefixes: ["local.server"], onDemand: [], owners: {}, timezone: "UTC", guard, exec: async () => { throw new Error("ENOENT"); }, uid: 1, now: NOW });
  assert.equal(noLaunchctl.items[0].health, "unknown");
  assert.deepEqual(parsePlist("<plist><array><string>a &amp; b</string><false/></array></plist>"), ["a & b", false]);
  const next = new Date(nextCalendarRun([{ Hour: 2, Minute: 0 }], NOW)!);
  assert.deepEqual([next.getHours(), next.getMinutes()], [2, 0]);
});

test("crontab entries keep the schedule but not the command line", async () => {
  const exec: Exec = async () => ({ code: 0, stderr: "", stdout: "# c\nMAILTO=a@b.co\n0 3 * * * API_KEY=abc /x/backup.sh --password hunter2\n" });
  const { items } = await collectCrontab({ exec, timezone: "UTC", now: NOW });
  assert.deepEqual(items.map(i => [i.name, i.schedule, i.health]), [["backup.sh", "Daily at 03:00", "unknown"]]);
  assert.ok(!JSON.stringify(items).includes("hunter2"));
  const failed = await collectCrontab({ exec: async () => ({ code: 1, stdout: "", stderr: "permission denied" }), timezone: "UTC", now: NOW });
  assert.equal(failed.sources[0].state, "error");
});

test("published status files are allowlisted, sanitized and go stale", async t => {
  const { dir, put, guard } = home(t);
  const doc = {
    schemaVersion: 1, agent: "aiden", publishedAt: iso(-MIN), ttlMinutes: 60,
    skills: [{ name: "brief", hash: "abcdef0123456789" }],
    automations: [{ name: "daily", enabled: true, lastResult: "success", lastRunAt: iso(-HOUR), nextRunAt: iso(HOUR), link: "javascript:alert(1)" }],
    work: [{ title: "Plan", status: "in progress", link: "https://linear.app/x/issue/A-1?token=zzz" }],
  };
  const fresh = parseStatus(doc, { agents: ["Aiden"], now: NOW, sourceId: "s" });
  assert.deepEqual(fresh.items.map(i => [i.kind, i.health, i.link]), [["skill", "healthy", undefined], ["automation", "healthy", undefined], ["work", "running", "https://linear.app/x/issue/A-1"]]);
  const stale = parseStatus(doc, { agents: ["Aiden"], now: NOW + 2 * HOUR, sourceId: "s" });
  assert.deepEqual(stale.items.map(i => i.health), ["warning", "warning", "warning"]);

  put("feed/aiden.json", JSON.stringify(doc));
  put("feed/bad.json", "nope");
  put("feed/who.json", JSON.stringify({ ...doc, agent: "Invented" }));
  const { sources, items } = await collectStatusFeeds(join(dir, "feed"), ["Aiden"], guard, NOW);
  assert.equal(items.length, 3);
  assert.deepEqual(sources.map(s => s.state), ["ok", "ok", "error", "error"]);
});

test("Command Center's loops, runs and cards are reported honestly", () => {
  const statuses = new Map([["recurring-cards" as const, { intervalMs: MIN, startedAt: NOW - HOUR, runs: [{ startedAt: NOW - 1000, finishedAt: NOW, status: "failed" as const, error: "no" }] }]]);
  const { items } = loopItems([
    { id: "recurring-cards", name: "Recurring", agent: "Command Center", enabled: true },
    { id: "pr-merge", name: "PR", agent: "Command Center", enabled: true },
    { id: "auto-run", name: "Auto", agent: "Command Center", enabled: false },
  ], { now: NOW, timezone: "UTC", statuses });
  assert.deepEqual(items.map(i => [i.health, i.failures]), [["failing", 1], ["unknown", null], ["disabled", null]]);
  const run = { file: "f", title: "T", agent: "Auto" as const, started: iso(-MIN), finished: iso(0), status: "failed" as const };
  assert.deepEqual(runItems([run], NOW).items.map(i => [i.agent, i.health]), [["Linus", "warning"]]);
  const card = { id: "c", title: "Card", agent: "Aifred", column: "today", status: "In progress", url: "https://notion.so/c" };
  const cards = cardItems([card, { ...card, id: "d", column: "done" }] as never, new Map([["c", NOW]]));
  assert.deepEqual(cards.map(i => [i.health, i.status]), [["running", "Running"]]);
});

test("a slow or broken source degrades only itself", async t => {
  const slow = await collectSafely("slow", "Slow", () => new Promise(() => {}), 10);
  assert.deepEqual([slow.sources[0].state, slow.sources[0].detail], ["error", "Timed out"]);

  const { dir, put } = home(t);
  put(".hermes/cron/jobs.json", "{broken");
  put(".hermes/profiles/scout/skills/s/SKILL.md", skill("scouting"));
  put(".claude/skills/c/SKILL.md", skill("claude-thing"));
  const config = {
    timezone: "America/Los_Angeles",
    board: { agents: { vaultDir: "~/notes" } },
  } as unknown as AppConfig;
  const previous = process.env.COMMAND_CENTER_CONFIG;
  process.env.COMMAND_CENTER_CONFIG = put("config.json", JSON.stringify({ ...config, board: { agents: { vaultDir: "~/notes", resultsDir: join(dir, "runs") } } }));
  t.after(() => { if (previous === undefined) delete process.env.COMMAND_CENTER_CONFIG; else process.env.COMMAND_CENTER_CONFIG = previous; });
  const snapshot = await buildSnapshot(config, NOW, dir);
  assert.deepEqual(snapshot.items.filter(i => i.kind === "skill").map(i => [i.agent, i.name]).sort(), [["Claude Code", "claude-thing"], ["Scout", "scouting"]]);
  assert.equal(snapshot.sources.find(s => s.id === "cron:Aifred")!.state, "error");
  assert.equal(snapshot.agents.find(a => a.name === "Aiden")!.workObservable, false);
  assert.ok(!snapshot.agents.some(a => a.name === "Codex"));
  assert.deepEqual(agentOpsConfig(config).forbidden, ["~/notes"]);
});

test("reading board cards for the page never writes to Notion", async t => {
  const { dir, put } = home(t);
  const config = { timezone: "UTC", board: { notion: { tasks: "t", projects: "p" }, agents: { vaultDir: "~/notes", resultsDir: join(dir, "runs") } } };
  const env = { COMMAND_CENTER_CONFIG: put("config.json", JSON.stringify(config)), NOTION_TOKEN: "test" };
  const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [k, v] of Object.entries(previous)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  const calls: string[] = [];
  const page = { id: "11111111-1111-1111-1111-111111111111", url: "https://notion.so/x", last_edited_time: iso(0), created_time: iso(0), properties: {
    Name: { type: "title", title: [{ plain_text: "Stuck card" }] }, Status: { type: "status", status: { name: "Running" } }, Agent: { type: "select", select: { name: "Aifred" } },
  } };
  t.mock.method(globalThis, "fetch", async (url: string | URL, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
    return Response.json({ results: String(url).includes("/t/") ? [page] : [], has_more: false });
  });
  const snapshot = await buildSnapshot(config as unknown as AppConfig, NOW, dir);
  assert.equal(snapshot.sources.find(s => s.id === "board")!.state, "ok");
  assert.ok(calls.length && calls.every(c => c.startsWith("POST ") && c.endsWith("/query")), calls.join());
});
