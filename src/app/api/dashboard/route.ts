import { connection, type NextRequest } from "next/server";
import { buildDashboard } from "@/lib/dashboard";

export async function GET(request: NextRequest) {
  await connection(); // always per-request: this reads the live calendar
  try {
    const data = await buildDashboard(request.nextUrl.searchParams.get("week"));
    return Response.json(data, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    console.error(err);
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}
