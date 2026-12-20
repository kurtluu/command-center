import { createHash, timingSafeEqual } from "node:crypto";
import { assertAgentConfigured, startRoutedRun } from "./agents.ts";
import { clearAutoFollowUp } from "./board-activity.ts";
import { ActiveCardRunError, editCard, findNotionTaskIdByTitle, getActiveBlockerIds, moveCard, setCardContextUrl, TaskTitleMatchError } from "./board.ts";
import { isContextUrl, resolveRoutableAgent, ROUTABLE_AGENTS, type RoutableAgentName } from "./board-shared.ts";
import { hasNotion } from "./notion.ts";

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

export async function dispatchCard(input: { id: string; agent: RoutableAgentName; run?: boolean; contextUrl?: string }): Promise<DispatchResult> {
  const id = input.id.trim();
  if (!id || id.startsWith("app:")) throw new Error("Pick a task or agent card to dispatch");
  const shouldRun = input.run ?? input.agent !== "Linus";
  if (shouldRun && (await getActiveBlockerIds(id)).length) throw new Error("Card is blocked by incomplete dependencies");
  if (shouldRun) assertAgentConfigured(input.agent);
  const cardId = await editCard(id, { agent: input.agent });
  if (input.contextUrl) await setCardContextUrl(cardId, input.contextUrl);
  if (shouldRun) await startRoutedRun(cardId, Boolean(input.contextUrl));
  else if (input.agent === "Linus" && hasNotion()) clearAutoFollowUp(cardId);
  return { ok: true, id: cardId, agent: input.agent, started: shouldRun };
}

function completionTime(input: unknown): string {
  const invalid = "completed_at must be an ISO timestamp with a time zone";
  if (typeof input !== "string") throw new Error(invalid);
  const date = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(input)?.[1];
  if (!date) throw new Error(invalid);
  const day = new Date(`${date}T00:00:00Z`);
  const ms = Date.parse(input);
  if (!Number.isFinite(ms) || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date) throw new Error(invalid);
  if (ms > Date.now()) throw new Error("completed_at cannot be in the future");
  return new Date(ms).toISOString();
}

async function completeCard(body: Record<string, unknown>, rawId: unknown) {
  if (body.status !== "done") throw new Error("status must be done");
  if (body.agent !== undefined || body.run !== undefined) throw new Error("Completion cannot be combined with agent or run");
  const at = completionTime(body.completed_at);
  if (!hasNotion()) throw new Error("Notion is not configured");

  let id: string;
  if (rawId !== undefined) {
    if (body.title !== undefined) throw new Error("Provide either a card id or an exact title, not both");
    if (typeof rawId !== "string" || !rawId.trim() || rawId.trim().startsWith("app:")) {
      throw new Error("Provide a Notion card id");
    }
    id = rawId.trim();
  } else {
    if (typeof body.title !== "string" || !body.title.trim()) throw new Error("Provide a card id or an exact title");
    id = await findNotionTaskIdByTitle(body.title);
  }
  await moveCard(id, "done", undefined, at);
  return { ok: true, id, status: "done", completed_at: at };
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
  const rawContextUrl = body.context_url ?? body.session_url;
  if ([body.context_url, body.session_url].some(url => url !== undefined && !isContextUrl(url))) {
    return Response.json({ error: "Context URL must be an HTTP or HTTPS URL" }, { status: 400 });
  }
  const contextUrl = isContextUrl(rawContextUrl) ? rawContextUrl.trim() : undefined;
  if (body.status !== undefined || body.completed_at !== undefined) {
    try {
      if (contextUrl) throw new Error("Completion cannot be combined with a context URL");
      return Response.json(await completeCard(body, body.id !== undefined ? body.id : body.card_id));
    } catch (err) {
      if (err instanceof TaskTitleMatchError) {
        return Response.json({ error: err.message, candidates: err.candidates }, { status: 400 });
      }
      if (err instanceof ActiveCardRunError) {
        return Response.json({ error: err.message }, { status: 409 });
      }
      return Response.json({ error: (err as Error).message }, { status: 400 });
    }
  }
  if (typeof rawId !== "string" || !rawId.trim()) {
    return Response.json({ error: "Provide a card id" }, { status: 400 });
  }

  if (contextUrl && body.agent === undefined && body.run === undefined) {
    try {
      const id = rawId.trim();
      await setCardContextUrl(id, contextUrl);
      return Response.json({ ok: true, id, context_url: contextUrl });
    } catch (err) {
      return Response.json({ error: (err as Error).message }, { status: 400 });
    }
  }

  const agent = resolveRoutableAgent(body.agent);
  if (!agent) {
    return Response.json({ error: `Pick a routable agent: ${ROUTABLE_AGENTS.join(", ")}` }, { status: 400 });
  }

  if (body.run !== undefined && typeof body.run !== "boolean") {
    return Response.json({ error: "run must be a boolean" }, { status: 400 });
  }

  try {
    const result = await dispatchCard({ id: rawId, agent, run: body.run, contextUrl });
    return Response.json(result);
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
