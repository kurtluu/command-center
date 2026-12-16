import type { NextRequest } from "next/server";
import { startRun } from "@/lib/agents";

/** { id, followUp? }: starts the agent on that card; the card's status tracks the run. */
export async function POST(request: NextRequest) {
  try {
    const { id, followUp } = (await request.json()) as { id: string; followUp?: unknown };
    await startRun(id, followUp);
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
