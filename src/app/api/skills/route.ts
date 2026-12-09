import { connection } from "next/server";
import { loadConfig } from "@/lib/config";

// The skill buttons. Read from config/command-center.json on each request, like everything else there.
export async function GET() {
  await connection();
  return Response.json(loadConfig().skills ?? [], { headers: { "cache-control": "no-store" } });
}
