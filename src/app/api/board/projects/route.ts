import { createProject } from "@/lib/board";
import type { NewProject } from "@/lib/board-shared";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as NewProject;
    return Response.json(await createProject(body), { status: 201 });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
