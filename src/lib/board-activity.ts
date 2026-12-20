import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isContextUrl, isEstimate, type CardActivity } from "./board-shared.ts";
import { replaceFile } from "./replace-file.ts";

type ActivityInput<T = CardActivity> = T extends CardActivity ? Omit<T, "id" | "at"> : never;

const g = globalThis as typeof globalThis & {
  __ccSampleActivity?: Map<string, CardActivity[]>;
  __ccSampleContextUrls?: Map<string, string>;
  __ccSampleParentIds?: Map<string, string>;
  __ccSampleEstimates?: Map<string, number>;
};
const sampleActivity = (g.__ccSampleActivity ??= new Map());
const sampleContextUrls = (g.__ccSampleContextUrls ??= new Map());
const sampleParentIds = (g.__ccSampleParentIds ??= new Map());
const sampleEstimates = (g.__ccSampleEstimates ??= new Map());

function activityDir() {
  return process.env.COMMAND_CENTER_ACTIVITY_DIR || "fixtures/card-activity";
}

function activityFile(key: string) {
  const name = createHash("sha256").update(key).digest("hex");
  return join(activityDir(), `${name}.jsonl`);
}

const autoRunFile = (key: string) => `${activityFile(key)}.auto-run`;
const autoFollowUpFile = (id: string) => `${activityFile(id.replaceAll("-", "").toLowerCase())}.auto-follow-up`;

export function saveAutoFollowUp(id: string, request: string): void {
  const file = autoFollowUpFile(id);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  replaceFile(file, request);
}

export function readAutoFollowUp(id: string): string | undefined {
  try { return readFileSync(/* turbopackIgnore: true */ autoFollowUpFile(id), "utf8"); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

export function clearAutoFollowUp(id: string): void {
  rmSync(autoFollowUpFile(id), { force: true });
}

const contextUrlFile = (key: string) => `${activityFile(key)}.context-url`;

export function readContextUrl(key: string, sample: boolean): string | undefined {
  if (sample) return sampleContextUrls.get(key);
  try {
    const url = readFileSync(/* turbopackIgnore: true */ contextUrlFile(key), "utf8").trim();
    return isContextUrl(url) ? url : undefined;
  } catch {
    return undefined;
  }
}

export function writeContextUrl(key: string, sample: boolean, url: string | null): void {
  if (sample) {
    if (url === null) sampleContextUrls.delete(key);
    else sampleContextUrls.set(key, url);
    return;
  }
  const file = contextUrlFile(key);
  if (url === null) rmSync(file, { force: true });
  else {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    replaceFile(file, url);
  }
}

const parentIdFile = (key: string) => `${activityFile(key)}.parent-id`;

export function readParentId(key: string, sample: boolean): string | undefined {
  if (sample) return sampleParentIds.get(key);
  try {
    const id = readFileSync(/* turbopackIgnore: true */ parentIdFile(key), "utf8").trim();
    return id || undefined;
  } catch {
    return undefined;
  }
}

export function writeParentId(key: string, sample: boolean, parentId: string | null): void {
  if (sample) {
    if (parentId === null) sampleParentIds.delete(key);
    else sampleParentIds.set(key, parentId);
    return;
  }
  const file = parentIdFile(key);
  if (parentId === null) rmSync(file, { force: true });
  else {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    replaceFile(file, parentId);
  }
}

const sameParentId = (a: string, b: string) =>
  a.replaceAll("-", "").toLowerCase() === b.replaceAll("-", "").toLowerCase();

export function clearParentIdReferences(parentId: string, sample: boolean): void {
  if (sample) {
    for (const [key, value] of sampleParentIds) {
      if (sameParentId(value, parentId)) sampleParentIds.delete(key);
    }
    return;
  }
  const dir = activityDir();
  let entries: string[];
  try {
    entries = readdirSync(/* turbopackIgnore: true */ dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (!name.endsWith(".parent-id")) continue;
    const file = join(/* turbopackIgnore: true */ dir, name);
    try {
      const stored = readFileSync(/* turbopackIgnore: true */ file, "utf8").trim();
      if (stored && sameParentId(stored, parentId)) rmSync(file, { force: true });
    } catch {
      // Ignore unreadable or concurrently removed sidecars.
    }
  }
}

const estimateFile = (key: string) => `${activityFile(key)}.estimate`;

export function readEstimate(key: string, sample: boolean): number | undefined {
  if (sample) return sampleEstimates.get(key);
  try {
    const raw = readFileSync(/* turbopackIgnore: true */ estimateFile(key), "utf8").trim();
    const parsed = Number(raw);
    return raw && isEstimate(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function writeEstimate(key: string, sample: boolean, estimate: number | null): void {
  if (sample) {
    if (estimate === null) sampleEstimates.delete(key);
    else sampleEstimates.set(key, estimate);
    return;
  }
  const file = estimateFile(key);
  if (estimate === null) rmSync(file, { force: true });
  else {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    replaceFile(file, String(estimate));
  }
}

export function hasAutoRunClaim(key: string) {
  return existsSync(autoRunFile(key));
}

export function claimAutoRun(key: string): boolean {
  const file = autoRunFile(key);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
}

export function migrateLegacyActivity(from: string, to: string) {
  const oldFile = activityFile(from);
  const newFile = activityFile(to);
  if (existsSync(oldFile) && !existsSync(newFile)) renameSync(oldFile, newFile);
}

export function readActivity(key: string, sample: boolean): CardActivity[] {
  if (sample) return (sampleActivity.get(key) ?? []).slice().reverse();
  try {
    const lines = readFileSync(/* turbopackIgnore: true */ activityFile(key), "utf8").trim();
    return lines ? lines.split("\n").reverse().map(line => JSON.parse(line) as CardActivity) : [];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

export function recordActivity(key: string, sample: boolean, ...changes: ActivityInput[]) {
  writeActivity(key, sample, changes);
}

function writeActivity(key: string, sample: boolean, changes: ActivityInput[], at = new Date().toISOString()) {
  if (!changes.length) return;
  const entries = changes.map(change => ({ ...change, at, id: randomUUID() }));
  if (sample) {
    sampleActivity.set(key, [...(sampleActivity.get(key) ?? []), ...entries]);
    return;
  }
  const file = activityFile(key);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  appendFileSync(file, entries.map(entry => JSON.stringify(entry) + "\n").join(""), { mode: 0o600 });
}

export function recordTransition(key: string, sample: boolean, from: string, to: string, result?: { text: string; file?: string }, at?: string, reason?: "dispatched") {
  const changes: ActivityInput[] = [];
  if (from !== to) changes.push({ kind: "status", from, to, ...(reason && { reason }) });
  if (result?.text) changes.push({ kind: "result", ...result });
  writeActivity(key, sample, changes, at);
}

export function correctTransitionTime(key: string, status: string, at: string) {
  const entries = readActivity(key, false);
  const last = entries.findIndex(entry => entry.kind === "status");
  const entry = entries[last];
  if (entry?.kind !== "status" || entry.to !== status) {
    recordTransition(key, false, "Unknown", status, undefined, at);
  } else if (entry.at !== at) {
    entries[last] = { ...entry, at };
    replaceActivity(key, false, entries);
  }
}

function replaceActivity(key: string, sample: boolean, entries: CardActivity[]) {
  const chronological = entries.slice().reverse();
  if (sample) sampleActivity.set(key, chronological);
  else replaceFile(activityFile(key), chronological.map(entry => JSON.stringify(entry) + "\n").join(""));
}

export function deleteActivityComment(key: string, sample: boolean, entryId: string): CardActivity[] {
  const entries = readActivity(key, sample);
  const comment = entries.find(entry => entry.id === entryId && entry.kind === "comment");
  if (!comment) throw new Error("No comment found on this card");

  const remaining = entries.filter(entry => entry !== comment);
  replaceActivity(key, sample, remaining);
  return remaining;
}
