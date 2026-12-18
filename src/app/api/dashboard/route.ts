import { connection, type NextRequest } from "next/server";
import { getApplicationCount } from "@/lib/apps";
import { loadConfig } from "@/lib/config";
import { buildDashboard } from "@/lib/dashboard";
import { parseIsoDate } from "@/lib/time";

export async function GET(request: NextRequest) {
  await connection(); // always per-request: this reads the live calendar
  try {
    const params = request.nextUrl.searchParams;
    const data = await buildDashboard(params.get("week"));
    // The mini's health probe uses the bare dashboard URL and must not wait for Sheets.
    const applicationCount = params.get("applications") === "1"
      ? await getApplicationCount(loadConfig(), parseIsoDate(data.week.start)!, 7, data.now)
      : null;
    return Response.json({ ...data, applicationCount }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    console.error(err);
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}
