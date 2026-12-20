// What the drift alerts would have sent at given local times, from your calendar (or the saved sample).
// Nothing is sent and the log isn't touched: each moment is judged on its own, as if nothing had gone out yet.
//
//   npm run alerts:preview -- 2026-12-03T01:40 2026-12-02T12:05
//   npm run alerts:preview -- --sweep 2026-11-30 7     every 15 min for 7 days, one line per alert (first time it fires)
import { decide, evaluateAlerts, isBudgetedRule, type Alert } from "../src/lib/alerts.ts";
import { loadConfig } from "../src/lib/config.ts";
import { addDays, parseIsoDate, zonedToUtc } from "../src/lib/time.ts";

const config = loadConfig();
if (!config.alerts) { console.error("No alerts section in the config."); process.exit(1); }
const tz = config.timezone;
const at = (s: string) => {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!m) throw new Error(`Times look like 2026-12-03T01:40 (got ${s})`);
  return zonedToUtc({ y: +m[1], m: +m[2], d: +m[3] }, tz, +m[4], +m[5]);
};
const stamp = (ms: number) => new Date(ms).toLocaleString("en-US", { timeZone: tz, weekday: "short", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
const args = process.argv.slice(2);

if (args[0] === "--sweep") {
  const start = parseIsoDate(args[1]);
  if (!start) throw new Error("--sweep needs a start date like 2026-11-30");
  const days = Number(args[2] ?? 7);
  const t0 = zonedToUtc(start, tz), t1 = zonedToUtc(addDays(start, days), tz);
  const log: { at: number; key: string; rule: Alert["rule"]; text: string; status: "dry-run" }[] = [];
  for (let t = t0; t < t1; t += 15 * 60_000) {
    for (const d of decide(await evaluateAlerts(t, config), log, t, config)) {
      if (d.action !== "send") continue;
      log.push({ at: t, key: d.alert.key, rule: d.alert.rule, text: d.alert.text, status: "dry-run" });
      console.log(`${stamp(t).padEnd(22)} [${d.alert.rule}] ${d.alert.text}`);
    }
  }
  console.log(`\n${log.length} message${log.length === 1 ? "" : "s"} in ${days} days (${log.filter(e => isBudgetedRule(e.rule)).length} count toward the weekly budget).`);
} else {
  for (const s of args) {
    const t = at(s);
    const ds = decide(await evaluateAlerts(t, config), [], t, config);
    console.log(`${stamp(t)}: ${ds.length ? "" : "nothing"}`);
    for (const d of ds) console.log(`  ${d.action}${d.reason ? ` (${d.reason})` : ""} [${d.alert.rule}] ${d.alert.text}`);
  }
}
