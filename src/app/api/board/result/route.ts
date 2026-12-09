import { connection, type NextRequest } from "next/server";
import { latestResult } from "@/lib/agents";

export async function GET(request: NextRequest) {
  await connection();
  const id = request.nextUrl.searchParams.get("id") || "";
  const result = latestResult(id);
  return result ? Response.json(result) : Response.json({ error: "No saved result for this card" }, { status: 404 });
}
