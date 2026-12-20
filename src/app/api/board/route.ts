import { connection, type NextRequest } from "next/server";
import { createCard, editCard, getBoard, type CardEdits, type NewCard } from "@/lib/board";

export async function GET() {
  await connection();
  try {
    return Response.json(await getBoard({ includeNotificationActivity: true }), { headers: { "cache-control": "no-store" } });
  } catch (err) {
    console.error(err);
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}

/** New card: { title, area?, projectId?, agent?, request?, column? } */
export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as NewCard;
    const id = await createCard(body);
    return Response.json({ ok: true, id });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const { id, ...edits } = (await request.json()) as CardEdits & { id: string };
    await editCard(id, edits);
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
