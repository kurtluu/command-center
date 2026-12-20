import { connection } from "next/server";
import { BoardTemplateInputError, createRecurringCard, deleteRecurringCard, listRecurringCards, runDueRecurringCards, triggerRecurringCardNow, updateRecurringCard } from "@/lib/board-templates";
import { boardTemplateError, boardTemplateResponse, readBoardTemplateInput } from "@/lib/board-templates-api";

export async function GET() {
  await connection();
  try {
    return boardTemplateResponse({ recurring: listRecurringCards(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  } catch (err) {
    return boardTemplateError(err);
  }
}

export async function POST(request: Request) {
  try {
    const input = await readBoardTemplateInput(request);
    if (input.action === "runNow") return Response.json(await triggerRecurringCardNow(input.id));
    if (input.action === "runDue") return Response.json(await runDueRecurringCards());
    if (input.action !== undefined) throw new BoardTemplateInputError("Unknown recurring card action");
    return Response.json(createRecurringCard(input), { status: 201 });
  } catch (err) {
    return boardTemplateError(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const { id, ...edits } = await readBoardTemplateInput(request);
    return Response.json(updateRecurringCard(id, edits));
  } catch (err) {
    return boardTemplateError(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const { id } = await readBoardTemplateInput(request);
    deleteRecurringCard(id);
    return Response.json({ ok: true });
  } catch (err) {
    return boardTemplateError(err);
  }
}
