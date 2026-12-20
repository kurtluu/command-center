import { BoardTemplateInputError, boardTemplateObject } from "./board-templates.ts";

export async function readBoardTemplateInput(request: Request) {
  const input = await request.json().catch(() => null);
  return boardTemplateObject(input);
}

export function boardTemplateResponse(data: unknown) {
  return Response.json(data, { headers: { "cache-control": "no-store" } });
}

export function boardTemplateError(err: unknown) {
  if (err instanceof BoardTemplateInputError) return Response.json({ error: err.message }, { status: 400 });
  console.error("[board templates]", err);
  return Response.json({ error: "Could not complete the board templates or recurring cards request" }, { status: 500 });
}
