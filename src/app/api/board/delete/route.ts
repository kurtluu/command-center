import type { NextRequest } from "next/server";
import { deleteCard } from "@/lib/board";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as { id?: unknown } | null;
    if (typeof body?.id !== "string" || !body.id.trim()) throw new Error("No card id");
    await deleteCard(body.id.trim());
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
