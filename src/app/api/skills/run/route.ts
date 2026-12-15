import { connection, type NextRequest } from "next/server";
import { skillRunStatus, startSkillRun } from "@/lib/skill-runs";

/** The latest run of each click-to-run skill: running, or the last finished one with its result. */
export async function GET() {
  await connection();
  return Response.json(skillRunStatus(), { headers: { "cache-control": "no-store" } });
}

function allowedOrigin(headers: Headers): boolean {
  const origin = headers.get("origin");
  if (origin === null) return true;
  try {
    return new URL(origin).host === headers.get("host")?.toLowerCase();
  } catch {
    return false;
  }
}

/** { name }: starts that skill (it must have "run": true in config) and returns right away. */
export async function POST(request: NextRequest) {
  if (!allowedOrigin(request.headers)) return Response.json({ error: "Origin does not match the request host" }, { status: 403 });
  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== "application/json") return Response.json({ error: "Expected application/json" }, { status: 415 });

  try {
    const { name } = (await request.json()) as { name?: unknown };
    if (typeof name !== "string" || !/^[\w:-]{1,64}$/.test(name)) throw new Error("Bad skill name");
    const run = startSkillRun(name);
    return Response.json({ ok: true, run });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
