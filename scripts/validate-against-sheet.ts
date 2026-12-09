// Compares the categorizer's weekly hours against the hand-backfilled Calendar Analysis tab.
// Usage: node scripts/validate-against-sheet.ts [fixtures/events.json] [fixtures/sheet-hours.json]
import { readFileSync } from "node:fs";
import { analyzeWeek, makeCategorizer } from "../src/lib/analysis.ts";
import { loadFixtureEvents } from "../src/lib/calendar/fixture.ts";
import { dayBoundaries, addDays } from "../src/lib/time.ts";
import type { AppConfig } from "../src/lib/types.ts";

const config: AppConfig = JSON.parse(readFileSync(new URL("../config/command-center.json", import.meta.url), "utf8")); // your own config
const events = loadFixtureEvents(process.argv[2] || "fixtures/events.json");
const categorize = makeCategorizer(config);

// Hours you logged by hand per sheet row, one number per week starting at firstWeek (gitignored, personal):
// { "firstWeek": "2026-09-28", "rows": { "Sleep": [59.5, 57.7, ...], "Job": [...] } }
const expected = JSON.parse(readFileSync(process.argv[3] || "fixtures/sheet-hours.json", "utf8")) as { firstWeek: string; rows: Record<string, number[]> };
const SHEET = expected.rows;

const rowToCats = new Map<string, string[]>();
// A group with its own sheet row (Job) is checked as one row; children of a group without one (Exercise) keep theirs.
const groupRow = (id?: string) => config.groups.find(g => g.id === id)?.sheetRow;
for (const c of config.categories) if (c.sheetRow && !groupRow(c.group)) rowToCats.set(c.sheetRow, [c.id]);
for (const g of config.groups) if (g.sheetRow) rowToCats.set(g.sheetRow, config.categories.filter(c => c.group === g.id).map(c => c.id));
rowToCats.set("Unaccounted", ["unaccounted", "unsorted"]);

const [fy, fm, fd] = expected.firstWeek.split("-").map(Number);
const first = { y: fy, m: fm, d: fd };
const weeks = Math.max(...Object.values(SHEET).map(r => r.length));
const results: Record<string, number[]> = {};
const unsorted = new Set<string>();
for (let w = 0; w < weeks; w++) {
  const bounds = dayBoundaries(addDays(first, w * 7), 7, config.timezone);
  const a = analyzeWeek(events, bounds, categorize, config, Infinity);
  a.unsortedTitles.forEach(t => unsorted.add(t));
  for (const [row, cats] of rowToCats) {
    (results[row] ||= []).push(cats.reduce((s, c) => s + (a.hours[c] || 0), 0));
  }
}

let totalAbs = 0, totalSheet = 0;
console.log("row".padEnd(16), "mean |diff|  sheet avg  ours avg");
for (const [row, sheet] of Object.entries(SHEET)) {
  const ours = results[row] || [];
  const diffs = sheet.map((v, i) => Math.abs(v - (ours[i] || 0)));
  const mad = diffs.reduce((a, b) => a + b, 0) / diffs.length;
  totalAbs += diffs.reduce((a, b) => a + b, 0); totalSheet += sheet.reduce((a, b) => a + b, 0);
  const avg = (xs: number[]) => (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1);
  console.log(row.padEnd(16), mad.toFixed(1).padStart(10), avg(sheet).padStart(10), avg(ours).padStart(9),
    "  ", ours.map(v => v.toFixed(1)).join(" "));
}
console.log(`\nOverall: ${(100 - totalAbs / totalSheet * 100).toFixed(1)}% agreement (1 - Σ|diff| / Σsheet)`);
console.log("Unsorted titles:", [...unsorted].join(" | ") || "none");
