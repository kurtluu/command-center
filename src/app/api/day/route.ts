import { connection, type NextRequest } from "next/server";
import { buildDay } from "@/lib/day";

export async function GET(request: NextRequest) {
  await connection(); // always per-request: this reads the live calendar
  try {
    const data = await buildDay(request.nextUrl.searchParams.get("date"));
    return Response.json(data, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    console.error(err);
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}
