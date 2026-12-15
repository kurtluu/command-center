import { connection, type NextRequest } from "next/server";
import { latestResult, savedResult } from "@/lib/agents";
import { getCardActivity } from "@/lib/board";

export async function GET(request: NextRequest) {
  await connection();
  const id = request.nextUrl.searchParams.get("id") || "";
  const entryId = request.nextUrl.searchParams.get("entry");
  try {
    const entry = entryId ? (await getCardActivity(id)).find(e => e.id === entryId) : undefined;
    const result = entryId
      ? entry?.kind === "result" && entry.file ? savedResult(id, entry.file) : null
      : latestResult(id);
    return result ? Response.json(result) : Response.json({ error: "No saved result for this card" }, { status: 404 });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
