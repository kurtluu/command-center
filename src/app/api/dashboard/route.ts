import { connection, type NextRequest } from "next/server";
import { getApplicationCount } from "@/lib/apps";
import { loadConfig } from "@/lib/config";
import { buildDashboard } from "@/lib/dashboard";
import { parseIsoDate } from "@/lib/time";

export async function GET(request: NextRequest) {
  await connection(); // always per-request: this reads the live calendar
  try {
    const data = await buildDashboard(request.nextUrl.searchParams.get("week"));
    const applicationCount = await getApplicationCount(loadConfig(), parseIsoDate(data.week.start)!, 7, data.now);
    return Response.json({ ...data, applicationCount }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    console.error(err);
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}
