import { connection } from "next/server";
import { getSnapshot } from "@/lib/agent-ops";

// Read-only: skills, automations and current work for the Agents page.
export async function GET() {
  await connection();
  try {
    return Response.json(await getSnapshot(), { headers: { "cache-control": "no-store" } });
  } catch (err) {
    console.error("[agents] Snapshot failed:", err);
    return Response.json({ error: "Couldn't read agent status" }, { status: 500 });
  }
}
