import { connection, type NextRequest } from "next/server";
import { getBoardInsights } from "@/lib/board-insights";

export async function GET(request: NextRequest) {
  await connection();
  try {
    const weeks = request.nextUrl.searchParams.get("weeks");
    return Response.json(await getBoardInsights(weeks), { headers: { "cache-control": "no-store" } });
  } catch (err) {
    console.error(err);
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}
