import { connection, type NextRequest } from "next/server";
import { skillRunStatus, startSkillRun } from "@/lib/skill-runs";

/** The latest run of each click-to-run skill: running, or the last finished one with its result. */
export async function GET() {
  await connection();
  return Response.json(skillRunStatus(), { headers: { "cache-control": "no-store" } });
}

/** { name }: starts that skill (it must have "run": true in config) and returns right away. */
export async function POST(request: NextRequest) {
  try {
    const { name } = (await request.json()) as { name?: unknown };
    if (typeof name !== "string" || !/^[\w:-]{1,64}$/.test(name)) throw new Error("Bad skill name");
    const run = startSkillRun(name);
    return Response.json({ ok: true, run });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
