import { createHash, randomUUID } from "node:crypto";
import { migrateLegacyActivity } from "./board-activity.ts";
import { googleFetch, hasGoogleCredentials } from "./google/auth.ts";
import type { AppConfig } from "./types.ts";
import type { Card, Column } from "./board-shared.ts";

// Job applications from the Apps tab of the Job Search Tracker. The sheet stays the source of truth: the board
// stores application IDs and writes back Status + Update when you pick a new status.

const OPEN_INTERVIEW = /screen|interview|round|onsite|final|assessment|take.?home|hm\b/i;
const CLOSED = /reject|denied|declin|fail|filled|withdr|ghost|closed|no longer/i;


export function appColumn(status: string, appliedDaysAgo: number | null): Column | null {
  const s = status.trim();
  if (!s || /^pending$/i.test(s)) return appliedDaysAgo !== null && appliedDaysAgo > 30 ? null : "waiting"; // >30 days = ghosted, off the board
  if (/offer/i.test(s)) return "doing";
  if (CLOSED.test(s)) return "done";
  if (OPEN_INTERVIEW.test(s)) return "doing";
  return "waiting";
}

const q = (tab: string) => `'${tab.replace(/'/g, "''")}'`;

/** "MM/DD" → epoch ms. The sheet has no year: take this year, or last year if that would be in the future. */
function parseMd(md: string, now: number): number | null {
  const m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(md.trim());
  if (!m) return null;
  const nowD = new Date(now);
  let year = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : nowD.getFullYear();
  let t = new Date(year, Number(m[1]) - 1, Number(m[2])).getTime();
  if (!m[3] && t > now + 2 * 86_400_000) { year -= 1; t = new Date(year, Number(m[1]) - 1, Number(m[2])).getTime(); }
  return t;
}

const ID_HEADER = "Application ID";
const hash = (parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const appCardId = (base: string, tab: string, id: string) => `app:${hash([base, tab, id])}`;
const columnLetter = (index: number): string =>
  (index >= 26 ? columnLetter(Math.floor(index / 26) - 1) : "") + String.fromCharCode(65 + index % 26);

function appSheet(config: AppConfig) {
  const tab = config.board?.apps?.tab;
  return config.sheet && tab ? {
    base: `https://sheets.googleapis.com/v4/spreadsheets/${config.sheet.spreadsheetId}`,
    spreadsheetId: config.sheet.spreadsheetId, tab,
  } : null;
}

type AppSheet = NonNullable<ReturnType<typeof appSheet>>;

async function readAppRows(sheet: AppSheet) {
  if (!hasGoogleCredentials()) throw new Error("no Google token");
  const res = await googleFetch(`${sheet.base}/values/${encodeURIComponent(`${q(sheet.tab)}!1:2000`)}`);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(/insufficient|scope/i.test(text) ? "the Google token has no Sheets access" : `Sheets API ${res.status}`);
  }
  const rows = ((await res.json()) as { values?: string[][] }).values || [];
  const header = (rows[0] || []).map(h => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const idColumn = col(ID_HEADER.toLowerCase());
  const ids = new Set<string>();
  const apps = rows.slice(1).flatMap((row, index) => {
    const get = (name: string) => (row[col(name)] || "").trim();
    if (!get("company")) return [];
    const id = get(ID_HEADER.toLowerCase());
    if (id && ids.has(id)) throw new Error(`Duplicate ${ID_HEADER} in ${sheet.tab}; clear the ID on the copied row`);
    if (id) ids.add(id);
    return [{ row: index + 2, id, get }];
  });
  return { apps, header, idColumn, usedColumns: Math.max(0, ...rows.map(row => row.length)) };
}

type AppValueUpdate = { range: string; values: string[][] };

async function writeAppValues(sheet: AppSheet, data: AppValueUpdate[]) {
  const res = await googleFetch(`${sheet.base}/values:batchUpdate`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ valueInputOption: "RAW", data }),
  });
  if (!res.ok) throw new Error(`Sheets API ${res.status}: ${await res.text()}`);
}

async function ensureGridColumn(sheet: AppSheet, column: number) {
  const params = new URLSearchParams({ ranges: q(sheet.tab), fields: "sheets(properties(sheetId,title,gridProperties(columnCount)))" });
  const res = await googleFetch(`${sheet.base}?${params}`);
  if (!res.ok) throw new Error(`Sheets API ${res.status}: ${await res.text()}`);
  const { sheets } = await res.json() as { sheets: { properties: { sheetId: number; title: string; gridProperties: { columnCount: number } } }[] };
  const grid = sheets.find(entry => entry.properties.title === sheet.tab)?.properties;
  if (!grid) throw new Error(`No Apps worksheet named ${sheet.tab}`);
  const length = column + 1 - grid.gridProperties.columnCount;
  if (length <= 0) return;
  const append = await googleFetch(`${sheet.base}:batchUpdate`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ requests: [{ appendDimension: { sheetId: grid.sheetId, dimension: "COLUMNS", length } }] }),
  });
  if (!append.ok) throw new Error(`Sheets API ${append.status}: ${await append.text()}`);
}

type AppRows = Awaited<ReturnType<typeof readAppRows>>;
const g = globalThis as typeof globalThis & { __ccAppIdWrites?: Map<string, Promise<AppRows>> };
const appIdWrites = (g.__ccAppIdWrites ??= new Map());

async function initializeAppIds(sheet: AppSheet): Promise<AppRows> {
  const initial = await readAppRows(sheet);
  if (initial.apps.every(app => app.id)) return initial;
  if (initial.idColumn < 0) await ensureGridColumn(sheet, initial.usedColumns);

  const current = await readAppRows(sheet);
  const missing = current.apps.filter(app => !app.id);
  if (!missing.length) return current;

  if (current.idColumn < 0 && (initial.idColumn >= 0 || current.usedColumns !== initial.usedColumns)) {
    throw new Error(`Columns changed in ${sheet.tab}; reload the board to retry`);
  }
  const column = current.idColumn < 0 ? current.usedColumns : current.idColumn;
  const target = `${q(sheet.tab)}!${columnLetter(column)}`;
  const data = missing.map<AppValueUpdate>(app => ({ range: `${target}${app.row}`, values: [[randomUUID()]] }));
  if (current.idColumn < 0) data.unshift({ range: `${target}1`, values: [[ID_HEADER]] });
  await writeAppValues(sheet, data);

  const saved = await readAppRows(sheet);
  if (saved.apps.some(app => !app.id)) throw new Error(`Couldn't save every ${ID_HEADER} in ${sheet.tab}; reload the board to retry`);
  return saved;
}

function migrateAppActivity(sheet: AppSheet, apps: AppRows["apps"], onlyId?: string) {
  const legacyKey = (get: (name: string) => string) =>
    `app:${hash([sheet.spreadsheetId, sheet.tab, get("company"), get("role"), get("applied")])}`;
  const matches = new Map<string, string | null>();
  for (const { id, get } of apps) {
    const key = legacyKey(get);
    matches.set(key, matches.has(key) ? null : id);
  }
  for (const [key, id] of matches) {
    if (id && (!onlyId || id === onlyId)) {
      migrateLegacyActivity(key, appCardId(sheet.base, sheet.tab, id));
    }
  }
}

async function appRowsWithIds(sheet: AppSheet) {
  const current = await readAppRows(sheet);
  const key = `${sheet.base}/${sheet.tab}`;
  const pending = appIdWrites.get(key);
  if (pending) return pending;
  if (current.apps.every(app => app.id)) return current;
  const init = initializeAppIds(sheet).finally(() => appIdWrites.delete(key));
  appIdWrites.set(key, init);
  return init;
}

export async function getAppCards(config: AppConfig, now = Date.now()): Promise<Card[]> {
  const sheet = appSheet(config);
  if (!sheet) return [];
  const { apps } = await appRowsWithIds(sheet);
  migrateAppActivity(sheet, apps);
  const closedMs = (config.board?.apps?.closedDays ?? 14) * 86_400_000;
  const cards: Card[] = [];
  for (const { id, get } of apps) {
    if (!id) continue;
    const company = get("company");
    const applied = parseMd(get("applied"), now);
    const updated = parseMd(get("update"), now);
    const status = get("status") || "Pending";
    const column = appColumn(status, applied === null ? null : (now - applied) / 86_400_000);
    if (!column) continue;
    if (column === "done" && (updated ?? applied ?? 0) < now - closedMs) continue; // old rejections stay off the board
    const next = [get("next action"), get("next action date")].filter(Boolean).join(" · ");
    cards.push({
      id: appCardId(sheet.base, sheet.tab, id), source: "app", title: company, subtitle: get("role"), column, status,
      area: "Job Search", projectId: null,
      meta: next ? `Next: ${next}` : get("applied") ? `Applied ${get("applied")}` : undefined,
      notes: get("notes") || undefined,
      sort: -(updated ?? applied ?? 0),
    });
  }
  return cards;
}

async function findApp(config: AppConfig, id: string) {
  const sheet = appSheet(config);
  if (!sheet) throw new Error("No Apps tab configured");
  const { apps, header } = await readAppRows(sheet);
  const app = apps.find(app => app.id && appCardId(sheet.base, sheet.tab, app.id) === id);
  if (!app) throw new Error("No application card found");
  migrateAppActivity(sheet, apps, app.id);
  return { sheet, app, header };
}

export async function getAppActivityId(config: AppConfig, id: string) {
  await findApp(config, id);
  return id;
}

/** Resolves the current row by ID, writes Status and Update, and returns the previous status. */
export async function setAppStatus(config: AppConfig, id: string, status: string): Promise<string> {
  const { sheet, app, header } = await findApp(config, id);
  const from = app.get("status") || "Pending";
  if (from === status) return from;
  const letter = (name: string) => { const k = header.indexOf(name); if (k < 0) throw new Error(`No "${name}" column in ${sheet.tab}`); return columnLetter(k); };
  const d = new Date();
  const today = `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
  await writeAppValues(sheet, [
    { range: `${q(sheet.tab)}!${letter("status")}${app.row}`, values: [[status]] },
    { range: `${q(sheet.tab)}!${letter("update")}${app.row}`, values: [[today]] },
  ]);
  return from;
}
