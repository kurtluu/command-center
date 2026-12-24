import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { ForbiddenPathError, isMissing, safePath, safeRead, sanitize, tildify, type Guard } from "./safe.ts";
import type { Collected, Item, ParseState } from "./types.ts";

export type SkillRoot = { agent: string; path: string };

const SKIP = new Set(["node_modules", ".git", ".github", ".hub", ".archive", ".curator_backups", ".locks"]);

/** The few frontmatter fields shown, or why the block can't be trusted. */
export function parseFrontmatter(text: string): { fields: Record<string, string>; problem?: string } {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { fields: {}, problem: text.startsWith("---") ? "Unterminated frontmatter" : "No frontmatter" };
  const lines = match[1].split(/\r?\n/);
  const fields: Record<string, string> = {};
  let problem: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || /^[\s#-]/.test(line)) continue;
    const pair = /^([\w.-]+):(?:\s+(.*))?$/.exec(line);
    if (!pair) { problem = "Frontmatter has a line that isn't \"key: value\""; continue; }
    let value = (pair[2] ?? "").trim();
    if (value === "" || /^[>|][+-]?$/.test(value)) {
      const block: string[] = [];
      while (i + 1 < lines.length && /^(\s+|$)/.test(lines[i + 1])) block.push(lines[++i].trim());
      value = block.join(" ").trim();
    } else if (/^["']/.test(value)) {
      if (value.length < 2 || !value.endsWith(value[0])) {
        while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) value += ` ${lines[++i].trim()}`;
        if (!value.endsWith(value[0])) problem = "Unclosed quote in frontmatter";
      }
      value = value.slice(1, -1);
    } else {
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) value += ` ${lines[++i].trim()}`;
    }
    fields[pair[1]] = value;
  }
  if (!problem && !fields.description) problem = "No description in frontmatter";
  return { fields, problem };
}

/** Relative files the skill says it ships: markdown links, and `references/…`-style paths in backticks. */
export function referencedFiles(text: string): string[] {
  const prose = text.replace(/```[\s\S]*?```/g, "");
  const links = [...prose.matchAll(/\]\((?![a-z][a-z0-9+.-]*:|#|\/|~)([^)\s]+\.[A-Za-z0-9]{1,8})(?:#[^)\s]*)?\)/g)].map(m => m[1]);
  const code = [...prose.matchAll(/`((?:references|scripts|templates|assets)\/[\w./-]+\.[A-Za-z0-9]{1,8})`/g)].map(m => m[1]);
  return [...new Set([...links, ...code])].filter(p => !/[<>{}*$]/.test(p));
}

async function findSkillDirs(root: string, guard: Guard): Promise<{ dirs: string[]; skipped: number }> {
  const dirs: string[] = [];
  let skipped = 0;
  const seen = new Set<string>();
  async function walk(dir: string, depth: number) {
    let real: string;
    try { real = await safePath(dir, guard); }
    catch (e) {
      if (e instanceof ForbiddenPathError) skipped++;
      if (depth === 0 || !(e instanceof ForbiddenPathError || isMissing(e))) throw e;
      return;
    }
    if (seen.has(real)) return;
    seen.add(real);
    let entries;
    try { entries = await readdir(real, { withFileTypes: true }); }
    catch (e) { if (depth > 0) { skipped++; return; } throw e; }
    if (entries.some(e => e.name === "SKILL.md")) { dirs.push(dir); return; }
    if (depth >= 4) return;
    for (const entry of entries) {
      if (SKIP.has(entry.name) || !(entry.isDirectory() || entry.isSymbolicLink())) continue;
      await walk(join(dir, entry.name), depth + 1);
    }
  }
  await walk(root, 0);
  return { dirs, skipped };
}

async function readSkill(dir: string, root: SkillRoot, guard: Guard): Promise<Item> {
  const file = join(dir, "SKILL.md");
  const base: Item = {
    id: `skill:${root.agent}:${file}`, kind: "skill", agent: root.agent, sourceId: `skills:${root.agent}:${root.path}`,
    name: sanitize(dir.slice(dir.lastIndexOf("/") + 1), 80), location: tildify(file, guard.home), health: "healthy", reasons: [], parse: "ok",
  };
  let text: string;
  try {
    text = await safeRead(file, guard);
    base.updatedAt = (await stat(await safePath(file, guard))).mtimeMs;
  } catch (e) {
    const why = e instanceof ForbiddenPathError ? "Points into a private folder, not read" : "SKILL.md couldn't be read";
    return { ...base, parse: undefined, health: "unknown", reasons: [why] };
  }
  const { fields, problem } = parseFrontmatter(text);
  let parse: ParseState = "ok";
  const reasons: string[] = [];
  if (problem) { parse = "broken"; reasons.push(problem); }
  const missing: string[] = [];
  for (const ref of referencedFiles(text).slice(0, 50)) {
    const target = resolve(dir, ref);
    if (relative(dir, target).startsWith("..")) continue;
    try { await safePath(target, guard); }
    catch (e) { if (isMissing(e)) missing.push(ref); }
  }
  if (missing.length) {
    if (parse === "ok") parse = "missing-ref";
    reasons.push(`Missing referenced file: ${sanitize(missing.slice(0, 3).join(", "), 120)}`);
  }
  return {
    ...base,
    name: sanitize(fields.name, 80) || base.name,
    description: sanitize(fields.description, 240),
    version: sanitize(fields.version, 30) || undefined,
    hash: createHash("sha256").update(text).digest("hex").slice(0, 12),
    parse,
    health: reasons.length ? "warning" : "healthy",
    reasons,
  };
}

export async function collectSkills(root: SkillRoot, guard: Guard, now = Date.now()): Promise<Collected> {
  const source = { id: `skills:${root.agent}:${root.path}`, label: `${root.agent} skills (${tildify(root.path, guard.home)})`, agent: root.agent, checkedAt: now };
  try {
    const { dirs, skipped } = await findSkillDirs(root.path, guard);
    const items = await Promise.all(dirs.map(dir => readSkill(dir, root, guard)));
    const dataAt = items.reduce((max, i) => Math.max(max, i.updatedAt ?? 0), 0) || null;
    const detail = `${items.length} skills${skipped ? `, ${skipped} private or unreadable folders skipped` : ""}`;
    return { sources: [{ ...source, state: "ok", dataAt, detail }], items };
  } catch (e) {
    if (isMissing(e)) return { sources: [{ ...source, state: "not-found", detail: "Folder not found on this machine" }], items: [] };
    return { sources: [{ ...source, state: "error", detail: sanitize((e as Error).message) }], items: [] };
  }
}

/** Same skill name in more than one place: a duplicate, or drift when the copies differ. */
export function flagDuplicates(items: Item[]): Item[] {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    if (item.kind !== "skill" || !item.hash) continue;
    const key = item.name.toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const flagged = new Map<string, Item>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const drifted = new Set(group.map(i => i.hash)).size > 1;
    const agents = [...new Set(group.map(i => i.agent))].join(", ");
    for (const item of group) {
      const reason = drifted ? `Drifted: copies differ (${agents})` : `Duplicate: identical copies (${agents})`;
      flagged.set(item.id, { ...item, duplicate: true, drifted, health: "warning", reasons: [...item.reasons, reason] });
    }
  }
  return items.map(i => flagged.get(i.id) ?? i);
}

export async function discoverProfiles(hermesHome: string, guard: Guard): Promise<string[]> {
  try {
    const dir = await safePath(join(hermesHome, "profiles"), guard);
    return (await readdir(dir, { withFileTypes: true })).filter(e => e.isDirectory() && /^[\w.-]+$/.test(e.name) && !e.name.startsWith(".")).map(e => e.name).sort();
  } catch (e) {
    if (isMissing(e)) return [];
    throw e;
  }
}
