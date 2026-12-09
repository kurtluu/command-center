import type { NextRequest } from "next/server";
import { startRun } from "@/lib/agents";

/** { id }: starts the agent on that card and returns right away; the card's status tracks the run. */
export async function POST(request: NextRequest) {
  try {
    const { id } = (await request.json()) as { id: string };
    await startRun(id);
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
