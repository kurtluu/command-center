import { addBoardCardLink, removeBoardCardLink } from "../../../../lib/board.ts";

async function changeLink(request: Request, change: typeof addBoardCardLink) {
  try {
    const { fromId, toId, kind } = (await request.json()) ?? {};
    if (typeof fromId !== "string" || !fromId.trim() || typeof toId !== "string" || !toId.trim()) {
      throw new Error("Pick two task or agent cards");
    }
    if (kind !== "blocks" && kind !== "blocked_by" && kind !== "duplicate") {
      throw new Error("Pick a card relationship");
    }
    await change(fromId.trim(), toId.trim(), kind);
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}

export function POST(request: Request) {
  return changeLink(request, addBoardCardLink);
}

export function DELETE(request: Request) {
  return changeLink(request, removeBoardCardLink);
}
