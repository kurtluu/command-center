import { connection, type NextRequest } from "next/server";
import { alertSettings, decide, evaluateAlerts, logPath, readLog } from "@/lib/alerts";
import { loadConfig } from "@/lib/config";

// Drift alerts: settings, the recent log, and what a check would do right now (nothing is sent).
//   /api/alerts                          now
//   /api/alerts?at=2026-12-09T01:40      as if it were that local time (dry evaluation, for tuning rules)
export async function GET(request: NextRequest) {
  await connection();
  const config = loadConfig();
  const at = request.nextUrl.searchParams.get("at");
  let now = Date.now();
  if (at) {
    const m = at.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
    if (!m) return Response.json({ error: 'at must look like 2026-12-09T01:40 (local time)' }, { status: 400 });
    const { zonedToUtc } = await import("@/lib/time");
    now = zonedToUtc({ y: +m[1], m: +m[2], d: +m[3] }, config.timezone, +m[4], +m[5]);
  }
  try {
    const log = readLog(logPath(config));
    const decisions = config.alerts ? decide(await evaluateAlerts(now, config), at ? [] : log, now, config) : [];
    return Response.json(
      { settings: alertSettings(config), at: new Date(now).toISOString(), wouldDo: decisions, recent: log.slice(-20).reverse() },
      { headers: { "cache-control": "no-store" } });
  } catch (err) {
    console.error(err);
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}
