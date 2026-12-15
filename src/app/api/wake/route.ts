import { connection } from "next/server";
import { getWake } from "@/lib/wake";

export async function GET() {
  await connection(); // the note changes every morning
  return Response.json(await getWake(), { headers: { "cache-control": "no-store" } });
}
