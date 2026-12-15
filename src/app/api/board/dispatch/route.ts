import type { NextRequest } from "next/server";
import { handleBoardDispatch } from "@/lib/board-dispatch";

/** Authenticated API for Linus to set a card's agent and trigger its Run on the Mac mini. */
export async function POST(request: NextRequest) {
  return handleBoardDispatch(request);
}
