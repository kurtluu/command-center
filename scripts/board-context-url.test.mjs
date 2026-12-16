import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { isRunning, startAutoCard, startRun } from "../src/lib/agents.ts";
import { readContextUrl, writeContextUrl } from "../src/lib/board-activity.ts";
import { dispatchCard, handleBoardDispatch } from "../src/lib/board-dispatch.ts";
import { isContextUrl } from "../src/lib/board-shared.ts";
import { getAgentCard, getBoard, setCardContextUrl } from "../src/lib/board.ts";

const sessionUrl = "https://app.devin.ai/sessions/example-session";

function setEnv(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function workDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "cc-context-url-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("only absolute HTTP(S) URLs qualify as card context", () => {
  assert.equal(isContextUrl(sessionUrl), true);
  assert.equal(isContextUrl("http://localhost:4321/conversation#turn-5"), true);
  for (const url of [null, {}, "", "/session/1", "https:relative", "https://", "https://[invalid]", "javascript:alert(1)", "ftp://example.com"]) {
    assert.equal(isContextUrl(url), false, String(url));
  }
});

test("context URL storage supports create, replace and clear without mixing sample and disk", t => {
  setEnv(t, { COMMAND_CENTER_ACTIVITY_DIR: join(workDir(t), "activity") });
  const sampleUrl = "https://example.test/sample";
  assert.equal(readContextUrl("test-card", false), undefined);
  assert.equal(readContextUrl("test-card", true), undefined);
  writeContextUrl("test-card", true, sampleUrl);
  writeContextUrl("test-card", false, sessionUrl);
  assert.equal(readContextUrl("test-card", true), sampleUrl);
  assert.equal(readContextUrl("test-card", false), sessionUrl);
  writeContextUrl("test-card", false, "https://example.test/next");
  assert.equal(readContextUrl("test-card", false), "https://example.test/next");
  writeContextUrl("test-card", false, null);
  writeContextUrl("test-card", true, null);
  assert.equal(readContextUrl("test-card", false), undefined);
  assert.equal(readContextUrl("test-card", true), undefined);
});

test("an unreadable context sidecar is treated as absent", t => {
  const dir = workDir(t);
  setEnv(t, { COMMAND_CENTER_ACTIVITY_DIR: dir });
  writeContextUrl("test-card", false, sessionUrl);
  const sidecar = join(dir, readdirSync(dir)[0]);
  rmSync(sidecar);
  mkdirSync(sidecar);
  assert.equal(readContextUrl("test-card", false), undefined);
});

test("authenticated dispatch accepts a conversation URL with an agent or on its own", async t => {
  setEnv(t, { BOARD_API_SECRET: "test-board-secret", NOTION_TOKEN: undefined });
  const { id } = (await getBoard()).cards.find(card => card.title === "Research the next interviewer");
  const dispatch = (body, token = "test-board-secret") => handleBoardDispatch(new Request("http://localhost/api/board/dispatch", {
    method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  }));
  assert.equal((await getAgentCard(id)).contextUrl, undefined);
  assert.equal((await dispatch({ id, context_url: sessionUrl }, "wrong")).status, 401);
  for (const body of [{ id, context_url: "" }, { id, agent: "Linus", session_url: "javascript:alert(1)" }, { id, context_url: null }]) {
    assert.equal((await dispatch(body)).status, 400);
  }
  assert.equal((await getAgentCard(id)).agent, "Claude Code");
  assert.equal((await getAgentCard(id)).contextUrl, undefined);
  assert.equal((await dispatch({ id: "missing", context_url: sessionUrl })).status, 400);

  const routed = await dispatch({ id, agent: "Linus", context_url: sessionUrl });
  assert.equal(routed.status, 200);
  assert.deepEqual(await routed.json(), { ok: true, id, agent: "Linus", started: false });
  assert.equal((await getAgentCard(id)).contextUrl, sessionUrl);

  const nextUrl = "https://example.test/conversation/next";
  const updated = await dispatch({ card_id: id, session_url: nextUrl });
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), { ok: true, id, context_url: nextUrl });
  assert.equal((await getAgentCard(id)).contextUrl, nextUrl);
  await setCardContextUrl(id, null);
  assert.equal((await getAgentCard(id)).contextUrl, undefined);
});

function notionRun(t, agent, agentUrl, agentResponse, optional = true) {
  const dir = workDir(t);
  const config = JSON.parse(readFileSync("config/command-center.example.json", "utf8"));
  config.board.agents.resultsDir = dir;
  config.board.agents.hermes.url = agentUrl;
  config.board.agents.hermes.envFile = join(dir, "hermes.env");
  writeFileSync(config.board.agents.hermes.envFile, "API_SERVER_KEY=test-key\n");
  const configFile = join(dir, "config.json");
  writeFileSync(configFile, JSON.stringify(config));
  setEnv(t, {
    COMMAND_CENTER_CONFIG: configFile, COMMAND_CENTER_ACTIVITY_DIR: dir, GOOGLE_TOKEN_PATH: undefined,
    NOTION_TOKEN: "test-notion-token", EMMY_WEBHOOK_URL: agentUrl, EMMY_WEBHOOK_SECRET: "test-webhook-secret",
  });
  const card = {
    id: "agent-card",
    url: "https://www.notion.so/agent-card",
    last_edited_time: new Date().toISOString(),
    properties: {
      Name: { title: [{ plain_text: "Review outline" }] },
      Agent: { select: { name: agent } },
      Status: { status: { name: "To-Do's" } },
    },
    parent: { data_source_id: config.board.notion.tasks },
  };
  const contextWrites = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    const dest = String(url);
    if (dest === agentUrl) return agentResponse();
    if (dest.endsWith(`/pages/${card.id}`)) {
      if (init.method === "PATCH") {
        const { properties } = JSON.parse(init.body);
        if (properties["Context URL"]) {
          contextWrites.push(properties["Context URL"].url);
          if (!optional) return Response.json({ message: "Context URL is not a property that exists." }, { status: 400 });
        }
        Object.assign(card.properties, properties);
      }
      return Response.json(card);
    }
    assert.match(dest, /^https:\/\/api\.notion\.com\//);
    return Response.json({ results: dest.includes(config.board.notion.tasks) ? [card] : [], has_more: false });
  });
  return { id: card.id, contextWrites, page: card };
}

test("Notion is authoritative when Context URL exists, including when cleared", async t => {
  const { id, page } = notionRun(t, "Linus", "https://webhook.example.test/run", () => new Response(null, { status: 202 }));
  writeContextUrl(id.replaceAll("-", ""), false, sessionUrl);
  const getContext = async () => (await getBoard()).cards.find(card => card.id === id).contextUrl;
  const notionUrl = "https://app.devin.ai/sessions/from-notion";

  page.properties["Context URL"] = { type: "url", url: notionUrl };
  assert.equal(await getContext(), notionUrl);
  page.properties["Context URL"].url = null;
  assert.equal(await getContext(), undefined);
  delete page.properties["Context URL"];
  assert.equal(await getContext(), sessionUrl);
});

async function finishRun(id, start = () => startRun(id)) {
  await start();
  for (let i = 0; i < 100 && isRunning(id); i++) await setTimeout(10);
  assert.equal(isRunning(id), false);
  return getAgentCard(id);
}

test("Linus persists exact webhook links or builds a link from a session ID", async t => {
  const cases = [
    ["session URL provided", () => Response.json({ session_url: sessionUrl }), sessionUrl],
    ["session ID provided (Notion property absent)", () => Response.json({ session_id: "example-session" }), sessionUrl, false],
    ["invalid link", () => Response.json({ url: "javascript:alert(1)" })],
    ["empty response", () => new Response(null, { status: 202 })],
    ["malformed JSON", () => new Response("{", { headers: { "content-type": "application/json" } })],
  ];
  for (const [name, response, expected, optional] of cases) {
    await t.test(name, async sub => {
      const { id, contextWrites } = notionRun(sub, "Linus", "https://webhook.example.test/run", response, optional);
      const card = await finishRun(id);
      assert.equal(card.status, "Waiting");
      assert.match(card.result, /Sent to Linus/);
      assert.equal(card.contextUrl, expected);
      assert.equal(readContextUrl(id.replaceAll("-", ""), false), expected);
      assert.deepEqual(contextWrites, expected ? [expected] : []);
    });
  }
});

test("a Linus rerun clears the old context unless dispatch supplies a fresh URL", async t => {
  let first = true;
  const { id, contextWrites } = notionRun(t, "Linus", "https://webhook.example.test/run", () => {
    if (!first) return new Response(null, { status: 202 });
    first = false;
    return Response.json({ session_url: sessionUrl });
  });
  assert.equal((await finishRun(id)).contextUrl, sessionUrl);
  assert.equal((await finishRun(id)).contextUrl, undefined);
  assert.equal(readContextUrl(id.replaceAll("-", ""), false), undefined);

  const nextUrl = "https://app.devin.ai/sessions/next-session";
  const card = await finishRun(id, async () => {
    const { started } = await dispatchCard({ id, agent: "Linus", run: true, contextUrl: nextUrl });
    assert.equal(started, true);
  });
  assert.equal(card.contextUrl, nextUrl);
  assert.deepEqual(contextWrites, [sessionUrl, null, nextUrl]);
});

test("starting an Auto card clears existing context before it dispatches", async t => {
  const { id, page } = notionRun(t, "Auto", "https://webhook.example.test/run", () => new Response(null, { status: 202 }));
  page.properties.Status.status.name = "This week";
  await setCardContextUrl(id, sessionUrl);
  const card = await finishRun(id, async () => assert.equal(await startAutoCard(id), true));
  assert.equal(card.contextUrl, undefined);
});

test("a Linus follow-up replaces old context only after webhook acceptance", async t => {
  const nextUrl = "https://app.devin.ai/sessions/follow-up";
  let response = new Response(null, { status: 403 });
  const { id, page, contextWrites } = notionRun(t, "Linus", "https://webhook.example.test/run", () => response);
  page.properties.Status.status.name = "Waiting";
  await setCardContextUrl(id, sessionUrl);
  await assert.rejects(startRun(id, "Expand the outline."), /HTTP 403/);
  assert.equal((await getAgentCard(id)).contextUrl, sessionUrl);

  response = Response.json({ session_url: nextUrl }, { status: 202 });
  const card = await finishRun(id, () => startRun(id, "Expand the outline."));
  assert.equal(card.contextUrl, nextUrl);
  assert.deepEqual(contextWrites, [sessionUrl, nextUrl]);
});

test("a Linus acknowledgment without a URL preserves context set while delivery is pending", async t => {
  setEnv(t, { BOARD_API_SECRET: "test-board-secret" });
  const nextUrl = "https://app.devin.ai/sessions/follow-up";
  let publishContext = true;
  const { id, page, contextWrites } = notionRun(t, "Linus", "https://webhook.example.test/run", async () => {
    if (!publishContext) return new Response(null, { status: 202 });
    const updated = await handleBoardDispatch(new Request("http://localhost/api/board/dispatch", {
      method: "POST",
      headers: { authorization: "Bearer test-board-secret" },
      body: JSON.stringify({ card_id: id, context_url: nextUrl }),
    }));
    assert.equal(updated.status, 200);
    assert.equal((await getAgentCard(id)).contextUrl, nextUrl);
    return new Response(null, { status: 202 });
  });
  page.properties.Status.status.name = "Waiting";
  await setCardContextUrl(id, sessionUrl);
  const card = await finishRun(id, () => startRun(id, "Expand the outline."));
  assert.equal(card.contextUrl, nextUrl);
  assert.deepEqual(contextWrites, [sessionUrl, nextUrl]);

  publishContext = false;
  const withoutReplacement = await finishRun(id, () => startRun(id, "Expand the outline again."));
  assert.equal(withoutReplacement.contextUrl, undefined);
  assert.deepEqual(contextWrites, [sessionUrl, nextUrl, null]);
});

test("Aifred can attach a session URL to its saved result", async t => {
  const { id } = notionRun(t, "Aifred", "https://hermes.example.test/chat", () =>
    Response.json({ choices: [{ message: { content: "Review complete." } }], session_url: "invalid" }, { headers: { "x-session-url": sessionUrl } }));
  const card = await finishRun(id);
  assert.equal(card.status, "Needs review");
  assert.match(card.result, /Review complete/);
  assert.equal(card.contextUrl, sessionUrl);
});
