import type { NextRequest } from "next/server";
import { splitCard, type Column, type SubCardDraft } from "@/lib/board";

export async function POST(request: NextRequest) {
  try {
    const { parentId, column, subCards } = (await request.json()) as {
      parentId: string;
      column?: Column;
      subCards: SubCardDraft[];
    };
    const ids = await splitCard(parentId, subCards, column);
    return Response.json({ ok: true, ids });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
