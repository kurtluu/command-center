import { createHash } from "node:crypto";
import { googleFetch, hasGoogleCredentials } from "./google/auth.ts";
import type { AppConfig } from "./types.ts";
import type { Card, Column } from "./board-shared.ts";

// Job applications from the Apps tab of the Job Search Tracker. The sheet stays the source of truth: the board
// reads it and writes back only Status + Update (and only when you pick a new status on a card).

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

type AppCard = Card & { activityKey: string };

export async function getAppCards(config: AppConfig, now = Date.now()): Promise<AppCard[]> {
  const tab = config.board?.apps?.tab;
  if (!config.sheet || !tab) return [];
  if (!hasGoogleCredentials()) throw new Error("no Google token");
  const res = await googleFetch(`https://sheets.googleapis.com/v4/spreadsheets/${config.sheet.spreadsheetId}/values/${encodeURIComponent(`${q(tab)}!A1:K2000`)}`);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(/insufficient|scope/i.test(text) ? "the Google token has no Sheets access" : `Sheets API ${res.status}`);
  }
  const rows = ((await res.json()) as { values?: string[][] }).values || [];
  const header = (rows[0] || []).map(h => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const c = { company: col("company"), role: col("role"), applied: col("applied"), update: col("update"), status: col("status"), next: col("next action"), nextDate: col("next action date"), notes: col("notes") };
  const closedMs = (config.board?.apps?.closedDays ?? 14) * 86_400_000;
  const cards: AppCard[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const get = (k: number) => (k >= 0 ? (r[k] || "").trim() : "");
    const company = get(c.company);
    if (!company) continue;
    const applied = parseMd(get(c.applied), now);
    const updated = parseMd(get(c.update), now);
    const status = get(c.status) || "Pending";
    const column = appColumn(status, applied === null ? null : (now - applied) / 86_400_000);
    if (!column) continue;
    if (column === "done" && (updated ?? applied ?? 0) < now - closedMs) continue; // old rejections stay off the board
    const next = [get(c.next), get(c.nextDate)].filter(Boolean).join(" · ");
    cards.push({
      id: `app:${i + 1}`, source: "app", title: company, subtitle: get(c.role), column, status,
      activityKey: `app:${createHash("sha256").update(JSON.stringify([config.sheet.spreadsheetId, tab, company, get(c.role), get(c.applied)])).digest("hex")}`,
      area: "Job Search", projectId: null,
      meta: next ? `Next: ${next}` : get(c.applied) ? `Applied ${get(c.applied)}` : undefined,
      notes: get(c.notes) || undefined,
      sort: -(updated ?? applied ?? 0),
    });
  }
  return cards;
}

/** Writes Status and Update (today, M/D like the rest of the sheet) on one Apps row. */
export async function setAppStatus(config: AppConfig, row: number, status: string): Promise<void> {
  const tab = config.board?.apps?.tab;
  if (!config.sheet || !tab) throw new Error("No Apps tab configured");
  const hdr = await googleFetch(`https://sheets.googleapis.com/v4/spreadsheets/${config.sheet.spreadsheetId}/values/${encodeURIComponent(`${q(tab)}!A1:K1`)}`);
  if (!hdr.ok) throw new Error(`Sheets API ${hdr.status}`);
  const header = (((await hdr.json()) as { values?: string[][] }).values?.[0] || []).map(h => h.trim().toLowerCase());
  const letter = (name: string) => { const k = header.indexOf(name); if (k < 0) throw new Error(`No "${name}" column in ${tab}`); return String.fromCharCode(65 + k); };
  const d = new Date();
  const today = `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
  const res = await googleFetch(`https://sheets.googleapis.com/v4/spreadsheets/${config.sheet.spreadsheetId}/values:batchUpdate`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      valueInputOption: "RAW", // keep "12/08" as text like the rest of the column, not a parsed date
      data: [
        { range: `${q(tab)}!${letter("status")}${row}`, values: [[status]] },
        { range: `${q(tab)}!${letter("update")}${row}`, values: [[today]] },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Sheets API ${res.status}: ${await res.text()}`);
}
