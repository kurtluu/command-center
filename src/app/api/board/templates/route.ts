import { connection } from "next/server";
import { createTemplate, deleteTemplate, listTemplates, updateTemplate } from "@/lib/board-templates";
import { boardTemplateError, boardTemplateResponse, readBoardTemplateInput } from "@/lib/board-templates-api";

export async function GET() {
  await connection();
  try {
    return boardTemplateResponse({ templates: listTemplates() });
  } catch (err) {
    return boardTemplateError(err);
  }
}

export async function POST(request: Request) {
  try {
    return Response.json(createTemplate(await readBoardTemplateInput(request)), { status: 201 });
  } catch (err) {
    return boardTemplateError(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const { id, ...edits } = await readBoardTemplateInput(request);
    return Response.json(updateTemplate(id, edits));
  } catch (err) {
    return boardTemplateError(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const { id } = await readBoardTemplateInput(request);
    deleteTemplate(id);
    return Response.json({ ok: true });
  } catch (err) {
    return boardTemplateError(err);
  }
}
