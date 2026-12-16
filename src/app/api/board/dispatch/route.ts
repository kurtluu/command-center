import type { NextRequest } from "next/server";
import { handleBoardDispatch } from "@/lib/board-dispatch";

/** Authenticated API to dispatch or complete a board card. */
export async function POST(request: NextRequest) {
  return handleBoardDispatch(request);
}
