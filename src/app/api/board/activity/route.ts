import { connection, type NextRequest } from "next/server";
import { addCardComment, deleteCardComment, getCardActivity } from "@/lib/board";

export async function GET(request: NextRequest) {
  await connection();
  try {
    const id = request.nextUrl.searchParams.get("id") ?? "";
    return Response.json(await getCardActivity(id), { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const { id, text } = await request.json() as { id: string; text: string };
    return Response.json(await addCardComment(id, text));
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const { id, entryId } = await request.json() as { id: string; entryId: string };
    return Response.json(await deleteCardComment(id, entryId));
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
