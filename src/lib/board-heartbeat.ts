import { createHash, timingSafeEqual } from "node:crypto";
import { boardOrchestrator, heartbeatAgents, startAutoCard } from "./agents.ts";
import { listWeekAutoCards } from "./board.ts";
import { resolveRoutableAgent } from "./board-shared.ts";
import { hasNotion } from "./notion.ts";
import { loopFinished, loopStarted, registerLoop } from "./loop-status.ts";

const hash = (value: string) => createHash("sha256").update(value).digest();
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function handleBoardHeartbeat(request: Request): Promise<Response> {
  const secret = process.env.BOARD_HEARTBEAT_SECRET?.trim();
  if (!secret || !hasNotion() || boardOrchestrator() !== "aifred") {
    return json({ error: "Board heartbeat is disabled or not configured" }, 503);
  }
  const token = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization")?.trim() ?? "")?.[1];
  if (!token || !timingSafeEqual(hash(token), hash(secret))) return json({ error: "Unauthorized" }, 401);

  try {
    const agents = heartbeatAgents();
    if (request.method === "GET") {
      registerLoop("board-heartbeat", 30 * 60_000);
      loopStarted("board-heartbeat");
      const cards = (await listWeekAutoCards()).map(({ id, version, title, subtitle, request, area, priority, due, start }) =>
        ({ id, version, title, subtitle, request, area, priority, due, start }));
      loopFinished("board-heartbeat");
      return json({ agents, cards });
    }

    const body = await request.json().catch(() => null) as { id?: unknown; agent?: unknown; version?: unknown } | null;
    const id = typeof body?.id === "string" ? body.id.trim() : "";
    const agent = resolveRoutableAgent(body?.agent);
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) || !agent || !agents.includes(agent)) {
      return json({ error: "Provide a candidate's Notion page ID and a configured agent" }, 400);
    }
    const version = body?.version;
    if (typeof version !== "string" || !/^[a-f0-9]{64}$/.test(version)) {
      return json({ error: "Provide the candidate's version from GET" }, 400);
    }
    if (!(await startAutoCard(id.toLowerCase(), { agent, version }))) {
      return json({ error: "Card has changed or is no longer eligible" }, 409);
    }
    return json({ ok: true, id, agent, started: true });
  } catch (err) {
    console.error("[board-heartbeat] Request failed:", err);
    if (request.method === "GET") loopFinished("board-heartbeat", err);
    return json({ error: "Board heartbeat request failed" }, 500);
  }
}
