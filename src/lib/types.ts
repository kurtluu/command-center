import type { AgentModels } from "./board-shared.ts";
import type { StandupConfig } from "./standup.ts";

export type CalEvent = {
  id: string;
  title: string;
  start: number; // epoch ms
  end: number;
  colorId: string | null; // Google event colorId "1".."11", null = calendar default
};

export type Kind = "goal" | "limit" | "none";

export type CategoryConfig = {
  id: string;
  name: string;
  target: number | null;
  kind: Kind;
  color?: string; // gcal colorId, a NAMED_COLORS name (e.g. "eucalyptus"), "default", or hex
  group?: string;
  sheetRow?: string;
  distraction?: boolean;
  hideWhenZero?: boolean;
  hidden?: boolean; // still counted (history, sheet write-back), but no row on the dashboard
};

export type GroupConfig = { id: string; name: string; target: number | null; kind: Kind; color: string; sheetRow?: string };

export type AppConfig = {
  timezone: string;
  sleep: { plannedBedtime: string; targetHours: number; titlePattern: string };
  calendarDefaultColor: string | null;
  groups: GroupConfig[];
  categories: CategoryConfig[];
  rules: [string, string][];
  friendStopwords: string[];
  sheet?: { spreadsheetId: string; analysisTab: string };
  applications?: { spreadsheetId: string; tab: string; dateColumn?: string };
  weather?: { location: string; unit?: "fahrenheit" | "celsius"; refreshMin?: number }; // empty location hides the card
  skills?: SkillButton[];
  board?: BoardConfig;
  wake?: { logPath: string }; // wake-up streak note (see src/lib/wake.ts); "~/" is expanded. Omit to hide the card
  alerts?: AlertsConfig; // drift alerts by iMessage (see src/lib/alerts.ts). Omit to turn them off
  agentOps?: Partial<AgentOpsConfig>; // what the Agents page may read; omit for the defaults
};

export type AgentOpsConfig = {
  hermesHome: string;
  skillRoots: { agent: string; path: string }[]; // besides each Hermes profile's own skills folder
  profileAgents: Record<string, string>; // Hermes profile → agent name
  externalAgents: string[]; // can't be inspected here; they publish to statusDir
  statusDir: string;
  launchdDir: string;
  launchdPrefixes: string[];
  launchdOnDemand: string[];
  launchdOwners: Record<string, string>;
  forbidden: string[]; // never read, besides ~/Documents, ~/Desktop, iCloud Drive, life/private and the vault
};

export type CliAgentConfig = {
  command: string;
  args?: string[];
  timeoutMin?: number;
  ssh?: { host: string; identity: string };
};

export type BoardConfig = {
  notion: { tasks: string; projects: string }; // data source ids
  apps?: { tab: string; closedDays?: number }; // Apps tab of config.sheet; closed apps stay in Done this many days
  doneDays?: number; // finished tasks stay in Done this many days (default 7)
  agentModels?: AgentModels;
  agents?: {
    vaultDir: string; // where non-repository CLI agents and skills run
    resultsDir: string; // Markdown results, one file per run
    worktreesDir?: string; // default ~/command-center-worktrees
    repoDir?: string; // Git source checkout when the deployment is not a clone
    repoProjectIds?: string[]; // Notion projects whose cards always use a Command Center worktree
    // ssh: start CLI agents through "ssh <host>" instead of directly. On macOS a background service can't open
    // ~/Documents (privacy protection) and the run hangs; over SSH it gets sshd's disk access. Needs Remote Login
    // and a key in authorized_keys (see SETUP.md).
    claude?: CliAgentConfig;
    antigravity?: CliAgentConfig;
    hermes?: { url: string; envFile: string; keyVar?: string; model?: string; timeoutMin?: number; cli?: CliAgentConfig };
  };
};

export type AlertsConfig = {
  imessage?: { to: string };   // your phone number (+1…) or Apple ID email. Empty = dry run: alerts are logged, not sent
  checkEveryMin?: number;      // default 5
  weeklyBudget?: number;       // pace + limit messages per Mon–Sun week. Default 5
  quietHours?: [string, string]; // local "HH:MM" span when pace and limit alerts wait. Default ["02:30", "10:00"]
  bedtime?: false | { graceMin?: number; windowHours?: number }; // default 30 min after plannedBedtime, for 4h
  pace?: false | { checkpoints?: string[]; behindPct?: number; minBehindHours?: number }; // ["Wed 12:00", "Fri 12:00"], 25, 1
  standup?: false | StandupConfig; // default 09:00 local time, for 3h
  limits?: Record<string, number>; // category or group id → hours per day before a message (e.g. { "gaming": 2 })
  muted?: string[];            // "bedtime", "pace", "standup", "limit" or "limit:gaming"
  logPath?: string;            // default ~/.config/command-center/alerts-log.json
};

/** A button that copies a slash command for Claude Code. `args: true` leaves a trailing space to type into. */
export type SkillButton = {
  name: string;
  label?: string;
  hint?: string;
  args?: boolean; // the copied command ends with a space, ready for arguments
  // Click-to-run: the button runs the skill with Claude Code headless (board.agents.claude, same machine or SSH)
  // instead of copying it. Only for skills that finish without questions. Alt-click still copies.
  run?: boolean;
  runArgs?: string; // arguments passed on a run; "{now}" becomes the click time as HH:MM in config.timezone
  allowedTools?: string[]; // --allowedTools for the run (headless Claude Code can't ask for permission)
  timeoutMin?: number; // overrides board.agents.claude.timeoutMin
};

export const UNACCOUNTED = "unaccounted";
export const UNSORTED = "unsorted";

export type TimelineBlock = { day: number; s: number; e: number; title: string; cat: string; colorId: string | null };

export type WeekAnalysis = {
  start: number;
  end: number;
  hours: Record<string, number>; // category id -> hours (incl. unaccounted / unsorted)
  daily: Record<string, number>[]; // 7 days
  timeline: TimelineBlock[];
  distractions: [string, number][];
  friends: [string, number][];
  unsortedTitles: string[];
  loggedThrough: number; // instant up to which the week is "past" (min(now, end))
};

export type SleepNight = { date: string; bed: number; wake: number; hours: number }; // bed/wake: minutes from local midnight of wake date (bed may be negative)
