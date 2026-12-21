import { connection } from "next/server";
import { activityTarget } from "@/lib/board";
import { readBoardMetadata, updateBoardMetadata } from "@/lib/board-metadata";
import { hasNotion } from "@/lib/notion";

export async function GET() {
  await connection();
  try {
    return Response.json(readBoardMetadata(!hasNotion()), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.error(error);
    return Response.json({ error: "Couldn't load board labels and views" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const change = await request.json();
    if (!change || typeof change !== "object") throw new Error("Missing board metadata action");
    const target = change.action === "label" ? await activityTarget(change.cardId) : null;
    return Response.json(updateBoardMetadata(target?.sample ?? !hasNotion(), change, target?.key));
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 400 });
  }
}
