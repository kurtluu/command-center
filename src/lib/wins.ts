import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { loadConfig } from "./config.ts";
import { replaceFile } from "./replace-file.ts";
import { isoDate, localDateOf } from "./time.ts";

export type WinEntry = {
  id: string;
  date: string;
  title: string;
  whyItMatters: string;
  beforeMetric: string;
  afterMetric: string;
  proofUrl: string;
  proofLabel: string;
  learning: string;
  createdAt: number;
};

export type WinInput = Omit<WinEntry, "id" | "createdAt">;
const optionalFields = ["whyItMatters", "beforeMetric", "afterMetric", "proofUrl", "proofLabel", "learning"] as const;
const emptyFields = { whyItMatters: "", beforeMetric: "", afterMetric: "", proofUrl: "", proofLabel: "", learning: "" };

export function winsToday(now = Date.now()) {
  return isoDate(localDateOf(now, loadConfig().timezone));
}

export function isWinDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function parseWinInput(value: unknown, partial: true): Partial<WinInput> | null;
export function parseWinInput(value: unknown, partial?: false): WinInput | null;
export function parseWinInput(value: unknown, partial = false): Partial<WinInput> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  const input: Partial<WinInput> = partial ? {} : { ...emptyFields };
  if (!partial || "title" in body) {
    if (typeof body.title !== "string" || !body.title.trim()) return null;
    input.title = body.title.trim();
  }
  if (!partial || "date" in body) {
    if (typeof body.date !== "string" || !isWinDate(body.date)) return null;
    input.date = body.date;
  }
  for (const field of optionalFields) {
    if (!(field in body)) continue;
    if (typeof body[field] !== "string") return null;
    input[field] = body[field].trim();
  }
  if (input.proofUrl) {
    if (!/^https?:\/\//i.test(input.proofUrl)) return null;
    try {
      const url = new URL(input.proofUrl);
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      input.proofUrl = url.toString();
    } catch {
      return null;
    }
  }
  return input;
}

const winsPath = () => process.env.WINS_FILE_PATH || join(homedir(), ".command-center", "wins.json");

function writeWins(path: string, wins: WinEntry[]) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  replaceFile(path, JSON.stringify(wins, null, 2) + "\n");
}

function readWins(path: string): WinEntry[] {
  let contents: string;
  try {
    contents = readFileSync(/* turbopackIgnore: true */ path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const createdAt = Date.now();
    const wins = [{
      id: randomUUID(),
      date: winsToday(createdAt),
      title: "Obsidian vault reorg + evals",
      whyItMatters: "A more structured vault is valuable when evals show whether it improves retrieval.",
      beforeMetric: "Pre-reorg speed & correctness baseline · numbers to add",
      afterMetric: "Post-reorg speed & correctness benchmark · results pending",
      proofLabel: "Vault reorg evals",
      proofUrl: "",
      learning: "Benchmarking before and after makes invisible maintenance work feel like a real, shippable win.",
      createdAt,
    }];
    writeWins(path, wins);
    return wins;
  }
  const wins: unknown = JSON.parse(contents);
  if (!Array.isArray(wins)) throw new Error("Invalid wins file");
  return wins;
}

export function listWins() {
  return readWins(winsPath()).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
}

export function addWin(input: WinInput) {
  const path = winsPath();
  const wins = readWins(path);
  const win = { ...input, id: randomUUID(), createdAt: Date.now() };
  writeWins(path, [...wins, win]);
  return win;
}

export function updateWin(id: string, input: Partial<WinInput>) {
  const path = winsPath();
  const wins = readWins(path);
  const index = wins.findIndex(win => win.id === id);
  if (index < 0) return null;
  const win = { ...wins[index], ...input };
  wins[index] = win;
  writeWins(path, wins);
  return win;
}

export function deleteWin(id: string) {
  const path = winsPath();
  const wins = readWins(path);
  const remaining = wins.filter(win => win.id !== id);
  if (remaining.length === wins.length) return false;
  writeWins(path, remaining);
  return true;
}

export function summarizeWins(wins: WinEntry[], { date, weekStart, month }: { date: string; weekStart: string; month: string }) {
  const end = new Date(weekStart);
  end.setUTCDate(end.getUTCDate() + 7);
  const weekEnd = end.toISOString().slice(0, 10);
  const dayWins = wins.filter(win => win.date === date);
  const weekWins = wins.filter(win => win.date >= weekStart && win.date < weekEnd);
  const monthWins = wins.filter(win => win.date.startsWith(month + "-"));
  return { dayWins, weekWins, monthWins, dayCount: dayWins.length, weekCount: weekWins.length, monthCount: monthWins.length };
}
