import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { isOrcaCallId } from "./aifred-jr.ts";
import { AGENTS, normalizeAgent, type AgentName, type Card } from "./board-shared.ts";
import { loadConfig } from "./config.ts";

const statuses = ["completed", "failed", "cancelled", "dispatched"] as const;
export type RunStatus = typeof statuses[number];
export type BoardRun = {
  file: string;
  title: string;
  agent: AgentName;
  started: string;
  finished: string;
  status: RunStatus;
  orcaCallId?: string;
};

const g = globalThis as typeof globalThis & { __ccSampleRuns?: Map<string, string> };
const sampleRuns = (g.__ccSampleRuns ??= new Map());
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "run";
const shortId = (id: string) => id.replace(/-/g, "").slice(0, 8);

function resultsDir() {
  const dir = loadConfig().board?.agents?.resultsDir ?? "~/.local/share/command-center/runs";
  return dir.startsWith("~/") ? join(homedir(), dir.slice(2)) : dir;
}

export function saveRun(card: Card, text: string, status: RunStatus, started: number, sample: boolean, orcaCallId?: string): string {
  const start = new Date(started).toISOString();
  const file = `${start.slice(0, 10)}-${slug(card.title)}-${randomUUID()}-${shortId(card.id)}.md`;
  const body = [
    "---",
    `title: ${JSON.stringify(card.title)}`,
    `agent: ${card.agent}`,
    `card: ${card.url ?? card.id}`,
    `started: ${start}`,
    `finished: ${new Date().toISOString()}`,
    `status: ${status}`,
    ...(orcaCallId ? [`orcaCallId: ${orcaCallId}`] : []),
    "---",
    "",
    card.request ? `> ${card.request.replace(/\n/g, "\n> ")}\n` : "",
    text.trim(),
    "",
  ].join("\n");
  if (sample) sampleRuns.set(file, body);
  else {
    const dir = resultsDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, file), body);
  }
  return file;
}

function runFiles(dir: string) {
  try { return readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile() && e.name.endsWith(".md")).map(e => e.name); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

function diskResult(dir: string, file: string) {
  const path = join(dir, file);
  try {
    if (!lstatSync(path).isFile()) return null;
    return readFileSync(/* turbopackIgnore: true */ path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

function parseRun(file: string, text: string): BoardRun | null {
  const parts = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  if (!parts) return null;
  const fields = Object.fromEntries(parts[1].split(/\r?\n/).map(line => {
    const separator = line.indexOf(":");
    return [line.slice(0, separator), line.slice(separator + 1).trim()];
  }));
  const { card, started, finished } = fields;
  const agent = AGENTS.find(agent => agent === normalizeAgent(fields.agent));
  if (!card || !agent || !Number.isFinite(Date.parse(started)) || !Number.isFinite(Date.parse(finished))) return null;
  let title: unknown;
  try { title = JSON.parse(fields.title); } catch { return null; }
  if (typeof title !== "string") return null;
  const output = parts[2].trimStart().replace(/^(?:>[^\r\n]*\r?\n)+\s*/, "");
  const status = statuses.find(status => status === fields.status) ?? (output.startsWith("Run failed: ") ? "failed" : "completed");
  const { orcaCallId } = fields;
  return { file, agent, title, started, finished, status, ...(isOrcaCallId(orcaCallId) ? { orcaCallId } : {}) };
}

export function listBoardRuns(sample: boolean): BoardRun[] {
  const dir = sample ? "" : resultsDir();
  const files = sample ? sampleRuns.keys() : runFiles(dir);
  const runs: BoardRun[] = [];
  for (const file of files) {
    const text = sample ? (sampleRuns.get(file) ?? null) : diskResult(dir, file);
    const run = text && parseRun(file, text);
    if (run) runs.push(run);
  }
  return runs.sort((a, b) => Date.parse(b.finished) - Date.parse(a.finished));
}

export function boardRunOutput(file: string, sample: boolean): string | null {
  if (basename(file) !== file || !file.endsWith(".md")) return null;
  const text = sample ? sampleRuns.get(file) : diskResult(resultsDir(), file);
  return text && parseRun(file, text) ? text : null;
}

/** The newest saved result for a card, or null. */
export function latestResult(id: string): { file: string; text: string } | null {
  const dir = resultsDir();
  const suffix = `-${shortId(id)}.md`;
  let file: string | undefined;
  let newest = -Infinity;
  for (const name of runFiles(dir)) {
    if (!name.endsWith(suffix)) continue;
    const info = lstatSync(join(dir, name), { throwIfNoEntry: false });
    if (info?.isFile() && info.mtimeMs > newest) {
      file = name;
      newest = info.mtimeMs;
    }
  }
  return file ? savedResult(id, file) : null;
}

export function savedResult(id: string, file: string): { file: string; text: string } | null {
  if (basename(file) !== file || !file.endsWith(`-${shortId(id)}.md`)) return null;
  const text = sampleRuns.get(file) ?? diskResult(resultsDir(), file);
  return text === null ? null : { file, text };
}
