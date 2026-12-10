import { connection, type NextRequest } from "next/server";
import { daySummary, weekSummary } from "@/lib/summary";

// Plain-text numbers for agents (Hermes). Read-only.
//   /api/summary                  today + this week
//   /api/summary?date=2026-12-05  that day + its week
//   /api/summary?week=2026-11-23  that week only (any date in it works)
export async function GET(request: NextRequest) {
  await connection(); // always per-request: this reads the live calendar
  const q = request.nextUrl.searchParams;
  const date = q.get("date"), week = q.get("week");
  const bad = [date, week].find(v => v && !/^\d{4}-\d{2}-\d{2}$/.test(v));
  if (bad) return new Response(`Dates must look like 2026-12-05 (got "${bad}")\n`, { status: 400 });
  try {
    const parts = week && !date ? [await weekSummary(week)] : [await daySummary(date), await weekSummary(date)];
    return new Response(parts.join("\n\n") + "\n", { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  } catch (err) {
    console.error(err);
    return new Response(`Error: ${(err as Error).message}\n`, { status: 500 });
  }
}
