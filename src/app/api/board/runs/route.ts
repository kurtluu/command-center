import { connection, type NextRequest } from "next/server";
import { boardRunOutput, listBoardRuns } from "@/lib/board-runs";
import { hasNotion } from "@/lib/notion";

export async function GET(request: NextRequest) {
  await connection();
  const file = request.nextUrl.searchParams.get("file");
  const sample = !hasNotion();
  const headers = { "cache-control": "no-store" };
  try {
    if (file === null) return Response.json(listBoardRuns(sample), { headers });
    const text = boardRunOutput(file, sample);
    return text === null
      ? Response.json({ error: "No saved output for this run" }, { status: 404, headers })
      : Response.json({ text }, { headers });
  } catch {
    return Response.json({ error: "Could not read saved runs" }, { status: 500, headers });
  }
}
