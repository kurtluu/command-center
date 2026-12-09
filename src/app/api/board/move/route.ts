import type { NextRequest } from "next/server";
import { COLUMNS, moveCard, type Column } from "@/lib/board";

/** { id, column } for tasks and agent cards; { id, appStatus } for applications. */
export async function POST(request: NextRequest) {
  try {
    const { id, column, appStatus } = (await request.json()) as { id: string; column?: Column; appStatus?: string };
    if (!id) throw new Error("No card id");
    if (column && !COLUMNS.some(c => c.id === column)) throw new Error(`Unknown column ${column}`);
    await moveCard(id, column ?? null, appStatus);
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
