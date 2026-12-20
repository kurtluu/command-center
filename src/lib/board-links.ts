import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { normalizeCardId, type CardLinkKind, type CardLinks } from "./board-shared.ts";
import { replaceFile } from "./replace-file.ts";

type Edge = [string, string];
type LinkStore = { blocks: Edge[]; duplicates: Edge[] };

const g = globalThis as typeof globalThis & { __ccSampleLinks?: LinkStore };
const emptyStore = (): LinkStore => ({ blocks: [], duplicates: [] });
const linksFile = () => join(process.env.COMMAND_CENTER_ACTIVITY_DIR || "fixtures/card-activity", "card-links.json");

function readStore(sample: boolean): LinkStore {
  if (sample) return (g.__ccSampleLinks ??= emptyStore());
  try {
    return JSON.parse(readFileSync(/* turbopackIgnore: true */ linksFile(), "utf8")) as LinkStore;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyStore();
    throw err;
  }
}

function writeStore(sample: boolean, store: LinkStore) {
  if (sample) {
    g.__ccSampleLinks = store;
    return;
  }
  const file = linksFile();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  replaceFile(file, JSON.stringify(store));
}

export function readAllCardLinks(sample: boolean): Map<string, CardLinks> {
  const store = readStore(sample);
  const links = new Map<string, CardLinks>();
  function add(id: string, kind: keyof CardLinks, other: string) {
    const key = normalizeCardId(id);
    const cardLinks = links.get(key) ?? {};
    (cardLinks[kind] ??= []).push(other);
    links.set(key, cardLinks);
  }
  for (const [from, to] of store.blocks) {
    add(from, "blocks", to);
    add(to, "blockedBy", from);
  }
  for (const [from, to] of store.duplicates) {
    add(from, "duplicates", to);
    add(to, "duplicates", from);
  }
  return links;
}

export function readCardLinks(id: string, sample: boolean): CardLinks | undefined {
  return readAllCardLinks(sample).get(normalizeCardId(id));
}

function linkEdge(fromId: string, toId: string, kind: CardLinkKind): Edge {
  const from = normalizeCardId(fromId);
  const to = normalizeCardId(toId);
  if (!from || !to || from.startsWith("app:") || to.startsWith("app:")) throw new Error("Pick two task or agent cards");
  if (from === to) throw new Error("A card cannot link to itself");
  if (kind !== "blocks" && kind !== "blocked_by" && kind !== "duplicate") throw new Error("Pick a card relationship");
  return kind === "blocked_by" || (kind === "duplicate" && from > to) ? [toId, fromId] : [fromId, toId];
}

const sameEdge = ([a, b]: Edge, [c, d]: Edge) =>
  normalizeCardId(a) === normalizeCardId(c) && normalizeCardId(b) === normalizeCardId(d);

function wouldCreateCycle(blocks: Edge[], [from, to]: Edge): boolean {
  const outgoing = new Map<string, string[]>();
  for (const [blocker, blocked] of blocks) {
    const key = normalizeCardId(blocker);
    const targets = outgoing.get(key) ?? [];
    targets.push(normalizeCardId(blocked));
    outgoing.set(key, targets);
  }
  const goal = normalizeCardId(from);
  const pending = [normalizeCardId(to)];
  const visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (id === goal) return true;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const target of outgoing.get(id) ?? []) pending.push(target);
  }
  return false;
}

export function addCardLink(fromId: string, toId: string, kind: CardLinkKind, sample: boolean): CardLinks | undefined {
  const edge = linkEdge(fromId, toId, kind);
  const store = readStore(sample);
  const key = kind === "duplicate" ? "duplicates" : "blocks";
  if (!store[key].some(existing => sameEdge(existing, edge))) {
    if (key === "blocks" && wouldCreateCycle(store.blocks, edge)) throw new Error("This link would create a dependency cycle");
    writeStore(sample, { ...store, [key]: [...store[key], edge] });
  }
  return readCardLinks(fromId, sample);
}

export function removeCardLink(fromId: string, toId: string, kind: CardLinkKind, sample: boolean): void {
  const edge = linkEdge(fromId, toId, kind);
  const store = readStore(sample);
  const key = kind === "duplicate" ? "duplicates" : "blocks";
  const edges = store[key].filter(existing => !sameEdge(existing, edge));
  if (edges.length !== store[key].length) writeStore(sample, { ...store, [key]: edges });
}

export function clearCardLinks(id: string, sample: boolean): void {
  const store = readStore(sample);
  const key = normalizeCardId(id);
  const keep = (edge: Edge) => !edge.some(endpoint => normalizeCardId(endpoint) === key);
  const blocks = store.blocks.filter(keep);
  const duplicates = store.duplicates.filter(keep);
  if (blocks.length !== store.blocks.length || duplicates.length !== store.duplicates.length) {
    writeStore(sample, { blocks, duplicates });
  }
}

export function resetSampleCardLinks(): void {
  g.__ccSampleLinks = emptyStore();
}
