import { connection, type NextRequest } from "next/server";
import { alertSettings, decide, evaluateAlerts, logPath, readLog, readSnoozedUntil, setAlertSnooze } from "@/lib/alerts";
import { loadConfig } from "@/lib/config";

const noStore = { headers: { "cache-control": "no-store" } };

// Drift alerts: settings, the recent log, and what a check would do right now (nothing is sent).
//   /api/alerts                          now
//   /api/alerts?view=history             settings and recent log only; no calendar lookup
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
    const snoozedUntil = config.alerts ? readSnoozedUntil(config) : null;
    const snapshot = { settings: alertSettings(config), snoozedUntil, recent: log.slice(-20).reverse() };
    if (request.nextUrl.searchParams.get("view") === "history") return Response.json(snapshot, noStore);
    const decisions = config.alerts ? decide(await evaluateAlerts(now, config), at ? [] : log, now, config, at ? null : snoozedUntil) : [];
    return Response.json({ ...snapshot, at: new Date(now).toISOString(), wouldDo: decisions }, noStore);
  } catch (err) {
    console.error(err);
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return Response.json({ error: "Expected application/json." }, { status: 415 });
  }
  const body = await request.json().catch(() => null);
  if (typeof body?.snooze !== "boolean") {
    return Response.json({ error: "snooze must be a boolean." }, { status: 400 });
  }
  try {
    const config = loadConfig();
    if (!config.alerts) return Response.json({ error: "Drift alerts are not configured." }, { status: 409 });
    return Response.json({ snoozedUntil: setAlertSnooze(config, body.snooze) }, noStore);
  } catch (err) {
    console.error(err);
    return Response.json({ error: "Could not update the alert snooze." }, { status: 500 });
  }
}
