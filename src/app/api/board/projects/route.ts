import { createProject, deleteProject, updateProjectColor } from "@/lib/board";
import type { NewProject } from "@/lib/board-shared";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as NewProject;
    return Response.json(await createProject(body), { status: 201 });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  try {
    const body = (await request.json()) as { id?: unknown; color?: unknown } | null;
    return Response.json(await updateProjectColor(body?.id, body?.color));
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  try {
    const body = (await request.json()) as { id: string } | null;
    await deleteProject(body?.id ?? "");
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
