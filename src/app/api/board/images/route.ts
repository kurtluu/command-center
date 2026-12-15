import { connection, type NextRequest } from "next/server";
import { addCardImage, deleteCardImage, getCardImages } from "@/lib/board";
import { imageFileError } from "@/lib/board-shared";

export async function GET(request: NextRequest) {
  await connection();
  try {
    const id = request.nextUrl.searchParams.get("id") ?? "";
    return Response.json(await getCardImages(id), { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const form = await request.formData();
    const id = form.get("id");
    const file = form.get("file");
    if (typeof id !== "string" || !id.trim()) throw new Error("No card id");
    if (!(file instanceof File)) throw new Error("Choose an image to attach");
    const error = imageFileError(file.size, file.type);
    if (error) throw new Error(error);
    return Response.json(await addCardImage(id, { name: file.name, type: file.type, data: new Uint8Array(await file.arrayBuffer()) }));
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const { id, imageId } = await request.json() as { id: string; imageId: string };
    return Response.json(await deleteCardImage(id, imageId));
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
