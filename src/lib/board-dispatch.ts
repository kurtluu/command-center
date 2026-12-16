import { createHash, timingSafeEqual } from "node:crypto";
import { assertAgentConfigured, startRun } from "./agents.ts";
import { editCard } from "./board.ts";
import { resolveRoutableAgent, type RoutableAgentName } from "./board-shared.ts";

export const BOARD_API_SECRET_HEADER = "x-board-api-secret";

export type DispatchResult = {
  ok: true;
  id: string;
  agent: RoutableAgentName;
  started: boolean;
};

function extractToken(headers: Headers): string | null {
  const auth = headers.get("authorization");
  if (auth) {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match?.[1]?.trim()) return match[1].trim();
  }
  const headerSecret = headers.get(BOARD_API_SECRET_HEADER)?.trim();
  return headerSecret || null;
}

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

function secretsMatch(provided: string, expected: string): boolean {
  return timingSafeEqual(digest(provided), digest(expected));
}

export async function dispatchCard(input: { id: string; agent: RoutableAgentName; run?: boolean }): Promise<DispatchResult> {
  const id = input.id.trim();
  if (!id || id.startsWith("app:")) throw new Error("Pick a task or agent card to dispatch");
  const shouldRun = input.run ?? input.agent !== "Linus";
  if (shouldRun) assertAgentConfigured(input.agent);
  const cardId = await editCard(id, { agent: input.agent });
  if (shouldRun) await startRun(cardId);
  return { ok: true, id: cardId, agent: input.agent, started: shouldRun };
}

export async function handleBoardDispatch(request: Request): Promise<Response> {
  const expected = process.env.BOARD_API_SECRET?.trim();
  if (!expected) {
    return Response.json(
      { error: "Board dispatch API isn't configured: set BOARD_API_SECRET in .env.local." },
      { status: 503 },
    );
  }

  const provided = extractToken(request.headers);
  if (!provided || !secretsMatch(provided, expected)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return Response.json({ error: "Request body must be a JSON object" }, { status: 400 });
  }

  const body = raw as Record<string, unknown>;
  const rawId = body.id ?? body.card_id;
  if (typeof rawId !== "string" || !rawId.trim()) {
    return Response.json({ error: "Provide a card id" }, { status: 400 });
  }

  const agent = resolveRoutableAgent(body.agent);
  if (!agent) {
    return Response.json({ error: "Pick a routable agent: Hermes, Claude Code, Antigravity, or Linus" }, { status: 400 });
  }

  if (body.run !== undefined && typeof body.run !== "boolean") {
    return Response.json({ error: "run must be a boolean" }, { status: 400 });
  }

  try {
    const result = await dispatchCard({ id: rawId, agent, run: body.run });
    return Response.json(result);
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
