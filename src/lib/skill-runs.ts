import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { runClaude } from "./agents.ts";
import { loadConfig } from "./config.ts";
import type { SkillButton } from "./types.ts";

// Click-to-run skill buttons: a button with `run: true` starts Claude Code headless in the vault (the same runner
// as the board's agent cards) and the launcher shows the result. Runs live in memory while the server is up and
// are saved as Markdown in board.agents.resultsDir, so the latest result of each skill survives a restart.
// Only skills named in config with `run: true` can be started, and nothing from the request reaches the prompt
// except that name.

export type SkillRun = {
  name: string;
  state: "running" | "done" | "failed";
  started: number;
  finished?: number;
  text?: string; // the run's final answer, or the error
  file?: string; // saved result, relative to resultsDir
};

const g = globalThis as typeof globalThis & { __ccSkillRuns?: Map<string, SkillRun> };
const runs: Map<string, SkillRun> = (g.__ccSkillRuns ??= new Map()); // skill name → latest run

const expand = (p: string) => (p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);
const resultsDir = () => expand(loadConfig().board?.agents?.resultsDir ?? "");
const filePrefix = (name: string) => `skill-${name}-`;

export function runnableSkills(): SkillButton[] {
  return (loadConfig().skills ?? []).filter(s => s.run);
}

/** "HH:MM" now in the dashboard's timezone. */
function nowHHMM(): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: loadConfig().timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
}

function prompt(skill: SkillButton): string {
  const args = (skill.runArgs ?? "").replace(/\{now\}/g, nowHHMM()).trim();
  return [
    `Run the /${skill.name} skill now${args ? ` with these arguments: ${args}` : ""}.`,
    ``,
    `You were started by a button on the user's Command Center and are running headless: you can't ask questions`,
    `or get permission for anything new, so make the reasonable call, note it, and keep going.`,
    `Never send, post, apply or publish anything outward-facing, and don't push to git.`,
    `Your final message is shown to the user as the result: make it the skill's report.`,
  ].join("\n");
}

export function startSkillRun(name: string): SkillRun {
  const skill = runnableSkills().find(s => s.name === name);
  if (!skill) throw new Error(`"${name}" isn't a click-to-run skill (add "run": true to it in config)`);
  if (!loadConfig().board?.agents?.claude) throw new Error("Claude Code isn't configured (board.agents.claude)");
  if (runs.get(name)?.state === "running") throw new Error(`/${name} is already running`);

  const run: SkillRun = { name, state: "running", started: Date.now() };
  runs.set(name, run);
  const extraArgs = skill.allowedTools?.length ? ["--allowedTools", skill.allowedTools.join(",")] : [];
  void runClaude(prompt(skill), { extraArgs, timeoutMin: skill.timeoutMin })
    .then(text => Object.assign(run, { state: "done", text: text.trim() }))
    .catch(e => Object.assign(run, { state: "failed", text: `Run failed: ${(e as Error).message}` }))
    .finally(() => {
      run.finished = Date.now();
      run.file = save(run);
    });
  return run;
}

function save(run: SkillRun): string | undefined {
  try {
    const dir = resultsDir();
    mkdirSync(dir, { recursive: true });
    const stamp = new Date(run.started).toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const file = `${stamp}-${filePrefix(run.name)}${run.state}.md`;
    const body = [
      "---",
      `skill: ${run.name}`,
      `state: ${run.state}`,
      `started: ${new Date(run.started).toISOString()}`,
      `finished: ${new Date(run.finished ?? Date.now()).toISOString()}`,
      "---",
      "",
      run.text ?? "",
      "",
    ].join("\n");
    writeFileSync(join(dir, file), body);
    return file;
  } catch {
    return undefined;
  }
}

/** The newest saved run of a skill, for after a restart. */
function savedRun(name: string): SkillRun | null {
  const dir = resultsDir();
  let files: string[];
  try { files = readdirSync(dir).filter(f => f.includes(`-${filePrefix(name)}`) && f.endsWith(".md")).sort(); } catch { return null; }
  const file = files[files.length - 1];
  if (!file) return null;
  try {
    const raw = readFileSync(join(dir, file), "utf8");
    const header = raw.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
    const metadata = header?.[1] ?? "";
    const fm = Object.fromEntries([...metadata.matchAll(/^(\w+): (.*)$/gm)].map(m => [m[1], m[2]]));
    const body = raw.slice(header?.[0].length ?? 0).trim();
    const started = Date.parse(fm.started) || statSync(join(dir, file)).mtimeMs;
    return { name, state: fm.state === "failed" ? "failed" : "done", started, finished: Date.parse(fm.finished) || undefined, text: body, file };
  } catch {
    return null;
  }
}

/** The latest run of every click-to-run skill (running, or the last finished one). */
export function skillRunStatus(): SkillRun[] {
  return runnableSkills()
    .map(s => runs.get(s.name) ?? savedRun(s.name))
    .filter((r): r is SkillRun => !!r);
}
