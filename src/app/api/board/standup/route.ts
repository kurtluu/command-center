import { connection } from "next/server";
import { buildStandupDigest } from "@/lib/standup";

export async function GET() {
  await connection();
  return Response.json(await buildStandupDigest(), { headers: { "cache-control": "no-store" } });
}
