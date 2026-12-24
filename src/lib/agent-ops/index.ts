// Builds the Agents page snapshot: every source is collected on its own, with a timeout, so one can't break the rest.
import { homedir } from "node:os";
import { join } from "node:path";
import { getBoard } from "../board.ts";
import { loadConfig } from "../config.ts";
import { hasNotion } from "../notion.ts";
import { running } from "../run-state.ts";
import type { AgentOpsConfig, AppConfig } from "../types.ts";
import { collectHermesCron } from "./hermes-cron.ts";
import { collectCrontab, collectLaunchd, exec } from "./launchd.ts";
import { cardItems, collectRuns, loopItems, type LoopSpec } from "./local.ts";
import { expandHome, sanitize, type Guard } from "./safe.ts";
import { collectSkills, discoverProfiles, flagDuplicates } from "./skills.ts";
import { collectStatusFeeds } from "./status-feed.ts";
import type { Agent, Collected, Snapshot, Source } from "./types.ts";

const TTL_MS = 30_000;
const TIMEOUT_MS = 8000;

export const DEFAULTS: AgentOpsConfig = {
  hermesHome: "~/.hermes",
  skillRoots: [
    { agent: "Claude Code", path: "~/.claude/skills" },
    { agent: "Codex", path: "~/.codex/skills" },
    { agent: "Orca", path: "~/.agents/skills" },
  ],
  profileAgents: { default: "Aifred", nightshift: "Nightshift", scout: "Scout" },
  externalAgents: ["Aiden", "Astra", "Carbon", "Neon", "Linus"],
  statusDir: "~/.local/share/command-center/agent-status",
  launchdDir: "~/Library/LaunchAgents",
  launchdPrefixes: ["local.", "ai.hermes."],
  launchdOnDemand: ["local.llama-qwen4"],
  launchdOwners: {
    "local.command-center": "Command Center",
    "local.command-center-updater": "Command Center",
    "local.nightshift": "Nightshift",
    "local.llama-qwen4": "Nightshift",
    "local.whoop-hook": "Aifred",
  },
  forbidden: [],
};

export function agentOpsConfig(config: AppConfig): AgentOpsConfig {
  const vault = config.board?.agents?.vaultDir;
  const merged = { ...DEFAULTS, ...config.agentOps };
  return { ...merged, forbidden: [...merged.forbidden, ...(vault ? [vault] : [])] };
}

export async function collectSafely(id: string, label: string, run: () => Promise<Collected> | Collected, timeoutMs = TIMEOUT_MS): Promise<Collected> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(run),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out")), timeoutMs); }),
    ]);
  } catch (e) {
    const source: Source = { id, label, checkedAt: Date.now(), state: "error", detail: sanitize((e as Error).message) };
    return { sources: [source], items: [] };
  } finally {
    clearTimeout(timer);
  }
}

function loopSpecs(config: AppConfig, env = process.env): LoopSpec[] {
  const production = env.NODE_ENV === "production";
  const notion = !!env.NOTION_TOKEN;
  const why = (ok: boolean, reason: string) => (ok ? undefined : reason);
  const prod = why(production, "Only runs in the production server");
  const orchestrator = env.BOARD_AUTO_RUN === "off" ? "off" : env.BOARD_ORCHESTRATOR?.trim() || "aifred";
  const alerts = !!config.alerts && (env.ALERTS === "on" || (production && env.ALERTS !== "off"));
  return [
    { id: "pr-merge", name: "Merged pull request poller", agent: "Command Center", enabled: production && notion && !!env.GITHUB_TOKEN?.trim(), why: prod ?? "Needs Notion and GitHub tokens" },
    { id: "auto-run", name: "Linus auto-run check", agent: "Command Center", enabled: production && notion && orchestrator === "linus", why: prod ?? "Orchestrator isn't set to linus" },
    { id: "recurring-cards", name: "Recurring cards", agent: "Command Center", enabled: production && notion, why: prod ?? "Needs a Notion token" },
    { id: "drift-alerts", name: "Drift alerts and standup", agent: "Command Center", enabled: alerts, why: "Alerts are off" },
    { id: "board-heartbeat", name: "Board heartbeat", agent: "Aifred", enabled: orchestrator === "aifred" && !!env.BOARD_HEARTBEAT_SECRET?.trim(), why: "Heartbeat isn't configured" },
  ];
}

async function collectBoard(now: number): Promise<Collected> {
  const source: Source = { id: "board", label: "Command Center board (Notion)", checkedAt: now, state: "ok" };
  if (!hasNotion()) return { sources: [{ ...source, state: "not-found", detail: "Notion isn't connected" }], items: [] };
  const items = cardItems((await getBoard({ includePullRequests: false, reconcile: false })).cards, running);
  return { sources: [{ ...source, dataAt: now, detail: `${items.length} agent cards` }], items };
}

export async function buildSnapshot(config: AppConfig = loadConfig(), now = Date.now(), home = homedir()): Promise<Snapshot> {
  const cfg = agentOpsConfig(config);
  const guard: Guard = { home, forbidden: cfg.forbidden };
  const at = (p: string) => expandHome(p, home);
  const hermes = at(cfg.hermesHome);
  const jobs: Promise<Collected>[] = [];
  const add = (id: string, label: string, run: () => Promise<Collected> | Collected) => jobs.push(collectSafely(id, label, run));

  let profiles: string[] = [];
  try { profiles = await discoverProfiles(hermes, guard); }
  catch (e) { add("hermes-profiles", "Hermes profiles", () => { throw e; }); }
  const hermesStores = ["default", ...profiles].map(name => ({
    agent: cfg.profileAgents[name] ?? name,
    home: name === "default" ? hermes : join(hermes, "profiles", name),
  }));

  const roots = [...hermesStores.map(s => ({ agent: s.agent, path: join(s.home, "skills") })), ...cfg.skillRoots.map(r => ({ agent: r.agent, path: at(r.path) }))];
  for (const root of roots) add(`skills:${root.agent}:${root.path}`, `${root.agent} skills`, () => collectSkills(root, guard, now));
  for (const store of hermesStores) add(`cron:${store.agent}`, `${store.agent} Hermes cron`, () => collectHermesCron(store, guard, config.timezone, now));
  add("launchd", "launchd agents", () => collectLaunchd({
    dir: at(cfg.launchdDir), prefixes: cfg.launchdPrefixes, onDemand: cfg.launchdOnDemand, owners: cfg.launchdOwners,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, guard, exec, uid: process.getuid?.() ?? 0, now,
  }));
  add("crontab", "crontab", () => collectCrontab({ exec, timezone: config.timezone, now, home }));
  add("command-center-loops", "Command Center loops", () => loopItems(loopSpecs(config), { now, timezone: config.timezone }));
  add("runs", "Command Center agent runs", () => collectRuns(now));
  add("board", "Command Center board (Notion)", () => collectBoard(now));

  const runners = ["Claude Code", "Aifred", "Linus", "Aifred Jr", ...(config.board?.agents?.antigravity ? ["Antigravity"] : [])];
  const registry = [...new Set([...runners, ...hermesStores.map(s => s.agent), ...cfg.externalAgents])];
  add("feed", "Status feed", () => collectStatusFeeds(at(cfg.statusDir), registry, guard, now));

  const results = await Promise.all(jobs);
  const sources = results.flatMap(r => r.sources);
  const items = flagDuplicates(results.flatMap(r => r.items));
  // A skills tool is only listed once its folder turns up.
  const seen = items.map(i => i.agent).filter(a => a !== "Unassigned" && a !== "Command Center");
  const published = new Set(sources.filter(s => s.id.startsWith("feed:") && s.agent).map(s => s.agent!));
  const agents: Agent[] = [...new Set([...registry, ...seen])].sort().map(name => {
    const workObservable = runners.includes(name) || items.some(i => i.agent === name && i.kind === "work") || published.has(name);
    const external = cfg.externalAgents.includes(name) && !published.has(name);
    return { name, workObservable, note: external ? "Runs elsewhere: skills and automations aren't observable until it publishes" : undefined };
  });
  return { generatedAt: now, agents, sources, items };
}

const g = globalThis as typeof globalThis & { __ccAgentOps?: { at: number; value: Promise<Snapshot> } };

export function getSnapshot(): Promise<Snapshot> {
  if (!g.__ccAgentOps || Date.now() - g.__ccAgentOps.at > TTL_MS) {
    const entry = { at: Date.now(), value: buildSnapshot() };
    entry.value.catch(() => { if (g.__ccAgentOps === entry) delete g.__ccAgentOps; });
    g.__ccAgentOps = entry;
  }
  return g.__ccAgentOps.value;
}
