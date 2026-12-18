import { deleteWin, parseWinInput, updateWin } from "../../../../lib/wins.ts";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Context) {
  const input = parseWinInput(await request.json().catch(() => null), true);
  if (!input || !Object.keys(input).length) {
    return Response.json({ error: "Enter valid win fields and an HTTP(S) proof link if provided." }, { status: 400 });
  }
  const win = updateWin((await params).id, input);
  return win ? Response.json(win) : Response.json({ error: "Win not found" }, { status: 404 });
}

export async function DELETE(_request: Request, { params }: Context) {
  return deleteWin((await params).id)
    ? new Response(null, { status: 204 })
    : Response.json({ error: "Win not found" }, { status: 404 });
}
