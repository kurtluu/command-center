import type { NextRequest } from "next/server";
import { cancelRun } from "@/lib/agents";

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  if (typeof body?.id !== "string" || !body.id) {
    return Response.json({ error: "A card ID is required" }, { status: 400 });
  }
  try {
    if (!await cancelRun(body.id)) {
      return Response.json({ error: "This card has no cancellable run" }, { status: 409 });
    }
    return Response.json({ ok: true });
  } catch {
    return Response.json({ error: "Could not finish cancelling this run. Check the card status before retrying." }, { status: 500 });
  }
}
