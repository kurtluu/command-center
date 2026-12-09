import { googleFetch } from "./auth.ts";
import type { AppConfig } from "../types.ts";
import type { Dashboard } from "../dashboard.ts";

// Fills one week's column of the "Calendar Analysis" tab from the dashboard numbers.
// Safety: by default only EMPTY cells are written, so nothing typed by hand is ever overwritten.

export type CellPlan = { row: number; label: string; a1: string; value: string; current: string; action: "write" | "skip-filled" | "same" };

const colLetter = (i: number) => { let s = ""; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
const q = (tab: string) => `'${tab.replace(/'/g, "''")}'`;

export async function planWeekColumn(dash: Dashboard, config: AppConfig, overwrite = false): Promise<{ column: string; cells: CellPlan[] }> {
  if (!config.sheet) throw new Error("No sheet configured in config/command-center.json");
  const { spreadsheetId, analysisTab } = config.sheet;
  const res = await googleFetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(`${q(analysisTab)}!A1:ZZ80`)}`);
  if (!res.ok) throw new Error(`Sheets API ${res.status}: ${await res.text()}`);
  const values = ((await res.json()) as { values?: string[][] }).values || [];
  const header = values[0] || [];
  const col = header.findIndex(h => (h || "").trim() === dash.review.sheetColumn);
  if (col < 0) throw new Error(`No column headed "${dash.review.sheetColumn}" in ${analysisTab}`);

  // label -> value
  const want = new Map<string, string>();
  const byId = new Map<string, number>();
  for (const r of dash.rows) { byId.set(r.id, r.actual); r.children?.forEach(c => byId.set(c.id, c.actual)); }
  for (const c of config.categories) if (c.sheetRow) want.set(c.sheetRow, String(byId.get(c.id) ?? 0));
  for (const g of config.groups) if (g.sheetRow) want.set(g.sheetRow, String(byId.get(g.id) ?? 0));
  want.set("Unaccounted", String(Math.round(((byId.get("unaccounted") || 0) + (byId.get("unsorted") || 0)) * 10) / 10));

  const cells: CellPlan[] = [];
  const add = (row: number, label: string, value: string) => {
    const current = (values[row]?.[col] || "").trim();
    const action = current === value ? "same" : current && !overwrite ? "skip-filled" : "write";
    cells.push({ row: row + 1, label, a1: `${colLetter(col)}${row + 1}`, value, current, action });
  };
  for (let i = 1; i < values.length; i++) {
    const label = (values[i]?.[0] || "").trim();
    if (want.has(label)) add(i, label, want.get(label)!);
    const list = label === "Top 3 Distractions" ? dash.review.distractions : label === "Top 3 Friends" ? dash.review.friends : null;
    if (list) for (let k = 0; k < 3; k++) add(i + k, `${label} #${k + 1}`, list[k] ? `${list[k][0]} ${list[k][1]}h` : "");
    if (label === "Comments") add(i, label, "Auto-filled by Command Center from Google Calendar; overlaps counted once (shortest event wins).");
  }
  return { column: dash.review.sheetColumn, cells: cells.filter(c => c.value !== "" || c.current !== "") };
}

export async function writeWeekColumn(plan: { cells: CellPlan[] }, config: AppConfig): Promise<number> {
  const { spreadsheetId, analysisTab } = config.sheet!;
  const data = plan.cells.filter(c => c.action === "write").map(c => ({ range: `${q(analysisTab)}!${c.a1}`, values: [[c.value]] }));
  if (!data.length) return 0;
  const res = await googleFetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchUpdate`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ valueInputOption: "USER_ENTERED", data }),
  });
  if (!res.ok) throw new Error(`Sheets API ${res.status}: ${await res.text()}`);
  return data.length;
}
