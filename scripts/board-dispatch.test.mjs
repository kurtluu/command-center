import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { configuredRoutableAgents, isRunning, startRun } from "../src/lib/agents.ts";
import { handleBoardDispatch } from "../src/lib/board-dispatch.ts";
import { diffBoardNotifications } from "../src/lib/board-notifications.ts";
import { AGENTS, resolveRoutableAgent, ROUTABLE_AGENTS } from "../src/lib/board-shared.ts";
import { addCardComment, createCard, getAgentCard, getBoard, getCardActivity } from "../src/lib/board.ts";
import { AUTO_DISPATCH_CONFIRMATION, emmyPrMarker } from "../src/lib/emmy-pr.ts";
import { running } from "../src/lib/run-state.ts";

function restoreEnv(t, keys) {
  const saved = keys.map(key => [key, process.env[key]]);
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function dispatchRequest(body, headers = {}) {
  return new Request("http://127.0.0.1:4321/api/board/dispatch", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("Auto is offered in the agent list and routable agent resolution accepts aliases", () => {
  assert.ok(AGENTS.includes("Auto"));
  assert.deepEqual(ROUTABLE_AGENTS, ["Claude Code", "Antigravity", "Codex", "Aifred", "Linus"]);
  assert.equal(resolveRoutableAgent(" codex "), "Codex");
  assert.equal(resolveRoutableAgent("Claude"), "Claude Code");
  assert.equal(resolveRoutableAgent("  claude code "), "Claude Code");
  assert.equal(resolveRoutableAgent("hermes"), "Aifred");
  assert.equal(resolveRoutableAgent(" AIFRED "), "Aifred");
  assert.equal(resolveRoutableAgent("Antigravity"), "Antigravity");
  assert.equal(resolveRoutableAgent("LINUS"), "Linus");
  assert.equal(resolveRoutableAgent("Auto"), null);
  assert.equal(resolveRoutableAgent("Emmy"), null);
  assert.equal(resolveRoutableAgent(null), null);
});

test("Auto cards go to the Linus webhook with routing metadata and instructions", async t => {
  restoreEnv(t, [
    "COMMAND_CENTER_CONFIG",
    "GOOGLE_TOKEN_PATH",
    "NOTION_TOKEN",
    "EMMY_WEBHOOK_URL",
    "EMMY_WEBHOOK_SECRET",
    "BOARD_API_SECRET",
    "COMMAND_CENTER_ACTIVITY_DIR",
  ]);
  const secret = "auto-webhook-secret";
  const activity = mkdtempSync(join(tmpdir(), "cc-auto-activity-"));
  t.after(() => rmSync(activity, { recursive: true, force: true }));
  const cfg = JSON.parse(readFileSync("config/command-center.example.json", "utf8"));
  const hermesEnv = join(activity, "hermes.env");
  writeFileSync(hermesEnv, "API_SERVER_KEY=stub-hermes");
  cfg.board.agents.resultsDir = activity;
  cfg.board.agents.hermes.envFile = hermesEnv;
  cfg.board.agents.hermes.url = "http://127.0.0.1:8642/test-auto-follow-up";
  process.env.COMMAND_CENTER_CONFIG = join(activity, "config.json");
  writeFileSync(process.env.COMMAND_CENTER_CONFIG, JSON.stringify(cfg));
  process.env.COMMAND_CENTER_ACTIVITY_DIR = activity;
  delete process.env.GOOGLE_TOKEN_PATH;
  process.env.NOTION_TOKEN = "stub-notion-token";
  process.env.EMMY_WEBHOOK_SECRET = secret;
  process.env.BOARD_API_SECRET = "stub-dispatch";

  const card = {
    id: "auto-card-1",
    url: "https://www.notion.so/auto-card-1",
    last_edited_time: new Date().toISOString(),
    properties: {
      Name: { title: [{ plain_text: "Triage weekly backlog" }] },
      Agent: { select: { name: "Auto" } },
      Request: { rich_text: [{ plain_text: "Sort the backlog and execute the top item." }] },
      Status: { status: { name: "This week" } },
    },
    parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
  };

  const deliveries = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    deliveries.push({ headers: req.headers, body: JSON.parse(Buffer.concat(chunks)) });
    res.writeHead(202).end();
  }).listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, "listening");
  process.env.EMMY_WEBHOOK_URL = `http://127.0.0.1:${server.address().port}/hook`;

  const liveFetch = globalThis.fetch;
  const writes = [];
  const prompts = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url === cfg.board.agents.hermes.url) {
      prompts.push(JSON.parse(init.body).messages[0].content);
      return Response.json({ choices: [{ message: { content: "I reviewed the backlog." } }] });
    }
    if (!String(url).startsWith("https://api.notion.com/")) return liveFetch(url, init);
    if (init?.method === "PATCH") {
      const { properties } = JSON.parse(init.body);
      writes.push({ status: properties.Status?.status.name, result: properties.Result?.rich_text[0]?.text.content });
      Object.assign(card.properties, properties);
      return Response.json(card);
    }
    if (String(url).endsWith(`/pages/${card.id}`)) return Response.json(card);
    return Response.json({
      results: String(url).includes("YOUR_TASKS_DATA_SOURCE_ID") ? [card] : [],
      has_more: false,
    });
  });

  const beforeDispatch = await getBoard({ includeNotificationActivity: true });
  await startRun(card.id);
  for (let i = 0; i < 100 && isRunning(card.id); i++) await setTimeout(10);
  assert.equal(isRunning(card.id), false);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].headers["x-webhook-secret"], secret);

  const { sent_at, ...payload } = deliveries[0].body;
  assert.equal(new Date(sent_at).toISOString(), sent_at);
  assert.equal(payload.agent, "Emmy");
  assert.equal(payload.routing, "auto");
  assert.equal(payload.requested_agent, "Auto");
  assert.deepEqual(payload.available_agents, ["Claude Code", "Antigravity", "Codex", "Aifred", "Linus"]);
  assert.match(payload.request, /assigned to Auto: pick the best agent/);
  assert.match(payload.request, /Sort the backlog and execute the top item\./);
  assert.match(payload.request, new RegExp(payload.pull_request_marker));

  assert.deepEqual(writes.map(w => w.status), ["Running", "Waiting"]);
  assert.equal(writes[1].result, `${AUTO_DISPATCH_CONFIRMATION}\n${payload.pull_request_marker}`);
  assert.equal(emmyPrMarker(card.id, writes[1].result), payload.pull_request_marker);
  const afterDispatch = await getBoard({ includeNotificationActivity: true });
  assert.ok((await getCardActivity(card.id)).some(entry =>
    entry.kind === "status" && entry.from === "Running" && entry.to === "Waiting" && entry.reason === "dispatched"));
  assert.deepEqual(diffBoardNotifications(beforeDispatch, afterDispatch), []);

  card.properties.Status.status.name = "Needs review";
  card.properties.Result = { rich_text: [{ plain_text: "Draft backlog reviewed; two entries lack estimates." }] };
  await startRun(card.id, "Estimate those two entries.");
  assert.match(deliveries.at(-1).body.request, /two entries lack estimates\.[\s\S]*Estimate those two entries\./);
  const route = () => handleBoardDispatch(dispatchRequest(
    { card_id: card.id, agent: "Aifred" }, { authorization: "Bearer stub-dispatch" },
  ));
  const awaitLocalRun = async () => {
    for (let i = 0; i < 100 && isRunning(card.id); i++) await setTimeout(10);
    assert.equal(isRunning(card.id), false);
  };
  assert.equal((await route()).status, 200);
  await awaitLocalRun();
  const afterLocalRun = await getBoard({ includeNotificationActivity: true });
  assert.deepEqual(diffBoardNotifications(afterDispatch, afterLocalRun).map(notice => notice.kind), ["agent-finished"]);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /Sort the backlog[\s\S]*two entries lack estimates\.[\s\S]*Estimate those two entries\./);
  assert.equal((await getAgentCard(card.id)).request, "Sort the backlog and execute the top item.");

  assert.equal((await route()).status, 200);
  await awaitLocalRun();
  assert.equal(prompts.length, 2);
  assert.doesNotMatch(prompts[1], /Estimate those two entries/, "the routed follow-up is consumed once");
});

test("POST /api/board/dispatch enforces auth, validates input, sets agent, and triggers Run", async t => {
  restoreEnv(t, ["COMMAND_CENTER_CONFIG", "NOTION_TOKEN", "BOARD_API_SECRET", "COMMAND_CENTER_ACTIVITY_DIR"]);
  const activity = mkdtempSync(join(tmpdir(), "cc-dispatch-activity-"));
  t.after(() => rmSync(activity, { recursive: true, force: true }));
  process.env.COMMAND_CENTER_CONFIG = "config/command-center.example.json";
  process.env.COMMAND_CENTER_ACTIVITY_DIR = activity;
  delete process.env.NOTION_TOKEN;
  delete process.env.BOARD_API_SECRET;

  const id = await createCard({ title: "Route me", agent: "Auto", request: "Handle this task." });

  // 503 when secret is not configured.
  const unconfigured = await handleBoardDispatch(dispatchRequest({ id, agent: "Hermes" }));
  assert.equal(unconfigured.status, 503);

  process.env.BOARD_API_SECRET = "top-secret-dispatch-token";

  // 401 when missing or wrong secret.
  assert.equal((await handleBoardDispatch(dispatchRequest({ id, agent: "Hermes" }))).status, 401);
  assert.equal(
    (await handleBoardDispatch(dispatchRequest({ id, agent: "Hermes" }, { authorization: "Bearer wrong-token" }))).status,
    401,
  );
  assert.equal(
    (await handleBoardDispatch(dispatchRequest({ id, agent: "Hermes" }, { "x-board-api-secret": "wrong" }))).status,
    401,
  );

  const auth = { authorization: "Bearer top-secret-dispatch-token" };

  // 400 validation errors.
  assert.equal((await handleBoardDispatch(dispatchRequest("{bad json", auth))).status, 400);
  assert.equal((await handleBoardDispatch(dispatchRequest({ agent: "Hermes" }, auth))).status, 400);
  assert.equal((await handleBoardDispatch(dispatchRequest({ id, agent: "Auto" }, auth))).status, 400);
  assert.equal((await handleBoardDispatch(dispatchRequest({ id, agent: "Hermes", run: "yes" }, auth))).status, 400);
  assert.equal((await handleBoardDispatch(dispatchRequest({ id: "app:s14", agent: "Hermes" }, auth))).status, 400);

  // Linus defaults to run: false (sets agent without triggering webhook loop), accepting card_id + X-Board-Api-Secret.
  const linusRes = await handleBoardDispatch(
    dispatchRequest({ card_id: id, agent: "Linus" }, { "x-board-api-secret": "top-secret-dispatch-token" }),
  );
  assert.equal(linusRes.status, 200);
  assert.deepEqual(await linusRes.json(), { ok: true, id, agent: "Linus", started: false });
  assert.equal((await getAgentCard(id)).agent, "Linus");
  assert.equal(isRunning(id), false);

  // Local agent with run: false only updates the agent.
  const claudeNoRun = await handleBoardDispatch(dispatchRequest({ id, agent: "Claude", run: false }, auth));
  assert.equal(claudeNoRun.status, 200);
  assert.deepEqual(await claudeNoRun.json(), { ok: true, id, agent: "Claude Code", started: false });
  assert.equal((await getAgentCard(id)).agent, "Claude Code");
  assert.equal(isRunning(id), false);

  // Refuses to dispatch while already running.
  running.set(id, Date.now());
  try {
    const busyRes = await handleBoardDispatch(dispatchRequest({ id, agent: "Hermes", run: false }, auth));
    assert.equal(busyRes.status, 400);
    assert.match((await busyRes.json()).error, /run to finish/);
  } finally {
    running.delete(id);
  }

  // Local agent with default run: true updates the agent and starts the run.
  const hermesRun = await handleBoardDispatch(dispatchRequest({ id, agent: "Hermes" }, auth));
  assert.equal(hermesRun.status, 200);
  assert.deepEqual(await hermesRun.json(), { ok: true, id, agent: "Aifred", started: true });
  assert.equal(isRunning(id), true);
  assert.equal((await getBoard()).cards.find(c => c.id === id)?.agent, "Aifred");

  // Wait for sample fakeRun or clear running state cleanly.
  for (let i = 0; i < 60 && isRunning(id); i++) await setTimeout(100);
  assert.equal(isRunning(id), false);
});

test("POST /api/board/dispatch fails before mutating Notion when a local agent is not configured", async t => {
  restoreEnv(t, ["COMMAND_CENTER_CONFIG", "NOTION_TOKEN", "BOARD_API_SECRET"]);
  const dir = mkdtempSync(join(tmpdir(), "cc-dispatch-cfg-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfgPath = join(dir, "config.json");
  writeFileSync(
    cfgPath,
    JSON.stringify({
      timezone: "America/Los_Angeles",
      sleep: { plannedBedtime: "00:00", targetHours: 8, titlePattern: "sleep" },
      calendarDefaultColor: null,
      groups: [],
      categories: [],
      rules: [],
      friendStopwords: [],
      board: {
        notion: { tasks: "tasks-ds", projects: "projects-ds" },
        agents: { vaultDir: dir, resultsDir: dir },
      },
    }),
  );
  process.env.COMMAND_CENTER_CONFIG = cfgPath;
  process.env.NOTION_TOKEN = "stub-notion";
  process.env.BOARD_API_SECRET = "dispatch-secret";

  const fetchMock = t.mock.method(globalThis, "fetch", () => {
    throw new Error("Notion should not be called when the target agent isn't configured");
  });

  const res = await handleBoardDispatch(
    dispatchRequest({ id: "card-1", agent: "Antigravity" }, { authorization: "Bearer dispatch-secret" }),
  );
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /Antigravity isn't configured/);
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.deepEqual(configuredRoutableAgents(), ["Linus"]);
});

test("POST /api/board/dispatch canonicalizes hyphenless Notion page IDs before starting a run", async t => {
  restoreEnv(t, ["COMMAND_CENTER_CONFIG", "GOOGLE_TOKEN_PATH", "NOTION_TOKEN", "BOARD_API_SECRET", "COMMAND_CENTER_ACTIVITY_DIR"]);
  const activity = mkdtempSync(join(tmpdir(), "cc-dispatch-hyphen-"));
  t.after(() => rmSync(activity, { recursive: true, force: true }));
  process.env.COMMAND_CENTER_CONFIG = "config/command-center.example.json";
  process.env.COMMAND_CENTER_ACTIVITY_DIR = activity;
  delete process.env.GOOGLE_TOKEN_PATH;
  process.env.NOTION_TOKEN = "stub-notion";
  process.env.BOARD_API_SECRET = "dispatch-secret";

  const canonicalId = "12345678-1234-1234-1234-1234567890ab";
  const hyphenlessId = canonicalId.replaceAll("-", "");
  const page = {
    id: canonicalId,
    url: `https://www.notion.so/${hyphenlessId}`,
    last_edited_time: new Date().toISOString(),
    properties: {
      Name: { title: [{ plain_text: "Route hyphenless id" }] },
      Agent: { select: { name: "Auto" } },
      Status: { status: { name: "This week" } },
    },
    parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
  };

  t.mock.method(globalThis, "fetch", (url, init) => {
    const u = String(url);
    if (u.startsWith("https://api.notion.com/v1/pages/")) {
      if (init?.method === "PATCH") {
        Object.assign(page.properties, JSON.parse(init.body).properties);
      }
      return Response.json(page);
    }
    if (u.includes("/query")) {
      return Response.json({
        results: u.includes("YOUR_TASKS_DATA_SOURCE_ID") ? [page] : [],
        has_more: false,
      });
    }
    return new Response("unexpected", { status: 500 });
  });

  const res = await handleBoardDispatch(
    dispatchRequest({ id: hyphenlessId, agent: "Linus", run: true }, { authorization: "Bearer dispatch-secret" }),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, id: canonicalId, agent: "Linus", started: true });
  for (let i = 0; i < 100 && isRunning(canonicalId); i++) await setTimeout(10);
  assert.equal(isRunning(canonicalId), false);
});

test("POST /api/board/dispatch completes an existing Notion task by id or exact title with its historical timestamp", async t => {
  restoreEnv(t, ["COMMAND_CENTER_CONFIG", "NOTION_TOKEN", "BOARD_API_SECRET", "COMMAND_CENTER_ACTIVITY_DIR"]);
  const activity = mkdtempSync(join(tmpdir(), "cc-dispatch-complete-"));
  t.after(() => rmSync(activity, { recursive: true, force: true }));
  process.env.COMMAND_CENTER_CONFIG = "config/command-center.example.json";
  process.env.COMMAND_CENTER_ACTIVITY_DIR = activity;
  process.env.NOTION_TOKEN = "stub-notion";
  process.env.BOARD_API_SECRET = "dispatch-secret";

  const page = (id, name) => ({
    id,
    properties: {
      Name: { title: [{ plain_text: name }] },
      Agent: { select: { name: "Auto" } },
      Status: { status: { name: "Needs review" } },
    },
    parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
  });
  const pages = [page("first", "Shipped card"), page("second", "Another card"),
    page("third", "Duplicate"), page("fourth", "Duplicate"), page("fifth", "Already shipped"),
    page("punctuation", "BOARD — Edit card details   inline"),
    page("reordered", "Inline editing for card details"),
    ...Array.from({ length: 11 }, (_, i) => page(`board-${i}`, `Board task ${i}`))];
  pages[4].properties.Status.status.name = "Done";
  pages[4].properties.Completed = { date: { start: "2025-02-11" } };
  const calls = [];
  const writes = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    calls.push(String(url));
    if (String(url).endsWith("/data_sources/YOUR_TASKS_DATA_SOURCE_ID/query")) {
      const { filter, start_cursor } = JSON.parse(init.body);
      const matches = pages.filter(p => {
        const title = p.properties.Name.title[0].plain_text.toLowerCase();
        return (filter.or ?? [filter]).some(condition => {
          assert.equal(condition.property, "Name");
          return condition.title.equals !== undefined ? title === condition.title.equals.toLowerCase()
            : title.includes(condition.title.contains.toLowerCase());
        });
      });
      const index = Number(start_cursor ?? 0);
      return Response.json({ results: matches.slice(index, index + 1), has_more: matches.length > index + 1, next_cursor: String(index + 1) });
    }
    const target = pages.find(p => String(url) === `https://api.notion.com/v1/pages/${p.id}`);
    if (!target) return new Response("Not found", { status: 404 });
    if (init?.method === "PATCH") {
      const { properties } = JSON.parse(init.body);
      writes.push({ id: target.id, properties });
      Object.assign(target.properties, properties);
    }
    return Response.json(target);
  });

  const input = { status: "done", completed_at: "2025-02-10T23:45:12-02:00" };
  const send = (body, headers = { authorization: "Bearer dispatch-secret" }) =>
    handleBoardDispatch(dispatchRequest(body, headers));
  assert.equal((await send({ ...input, id: "first" }, {})).status, 401);
  const unauthorized = await send({ ...input, title: "Board: edit card details inline" }, {});
  assert.equal(unauthorized.status, 401);
  assert.deepEqual(await unauthorized.json(), { error: "Unauthorized" });
  for (const body of [
    { ...input, id: "first", completed_at: undefined },
    { ...input, id: "first", completed_at: "2025-02-30T12:00:00Z" },
    { ...input, id: "first", completed_at: "2025-02-10T12:00:00" },
    { ...input, id: "first", completed_at: new Date(Date.now() + 86_400_000).toISOString() },
    { ...input, id: "first", run: true },
    { ...input, id: "first", title: "Another card" },
    { ...input, id: "app:first" },
    { ...input, id: "first", status: "waiting" },
  ]) assert.equal((await send(body)).status, 400);
  assert.equal(calls.length, 0);
  for (const title of ["Nonexistent", "shipped card", "Duplicate"]) {
    assert.equal((await send({ ...input, title })).status, 400);
  }
  const lookupError = "Expected exactly one board task with that title";
  const candidate = (id, title) => ({ id, title, status: "Needs review" });
  const missing = await send({ ...input, title: "Nonexistent" });
  assert.deepEqual(await missing.json(), { error: lookupError, candidates: [] });
  const duplicates = await send({ ...input, title: "Duplicate" });
  assert.deepEqual(await duplicates.json(), { error: lookupError, candidates: [
    candidate("third", "Duplicate"), candidate("fourth", "Duplicate"),
  ] });
  const near = await send({ ...input, title: "Board: edit card details inline" });
  assert.equal(near.status, 400);
  const result = await near.json();
  assert.equal(result.error, lookupError);
  assert.equal(result.candidates.length, 10);
  assert.deepEqual(result.candidates.slice(0, 2), [
    candidate("punctuation", "BOARD — Edit card details   inline"),
    candidate("reordered", "Inline editing for card details"),
  ]);
  assert.equal(writes.length, 0);

  running.set("first", Date.now());
  try {
    for (const selector of [{ id: "first" }, { title: "Shipped card" }]) {
      const conflict = await send({ ...input, ...selector });
      assert.equal(conflict.status, 409);
      assert.deepEqual(await conflict.json(), { error: "Card has an active agent run; wait for it to finish" });
    }
    assert.equal(writes.length, 0);
    assert.deepEqual(await getCardActivity("first"), []);
  } finally {
    running.delete("first");
  }

  const completed_at = "2025-02-11T01:45:12.000Z";
  for (const [id, selector] of [["first", { id: "first" }], ["second", { title: "Another card" }]]) {
    const body = { ...input, ...selector };
    const response = await send(body);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, id, status: "done", completed_at });
    assert.equal((await send(body)).status, 200);
    const entries = await getCardActivity(id);
    assert.equal(entries.length, 1);
    const { kind, from, to, at } = entries[0];
    assert.deepEqual({ kind, from, to, at }, { kind: "status", from: "Needs review", to: "Done", at: completed_at });
    assert.equal(isRunning(id), false);
  }
  assert.deepEqual(writes, ["first", "second"].map(id => ({
    id, properties: { Status: { status: { name: "Done" } }, Completed: { date: { start: "2025-02-11" } } },
  })));

  const [comment, original] = await addCardComment("first", "Keep this comment");
  const corrected = { status: "done", id: "first", completed_at: "2025-02-09T03:00:00Z" };
  const correction = await send(corrected);
  assert.equal(correction.status, 200);
  assert.deepEqual(await correction.json(), { ...corrected, ok: true, completed_at: "2025-02-09T03:00:00.000Z" });
  assert.equal((await send(corrected)).status, 200);
  assert.deepEqual(await getCardActivity("first"), [comment, { ...original, at: "2025-02-09T03:00:00.000Z" }]);

  const missingActivity = { ...input, title: "Already shipped" };
  assert.equal((await send(missingActivity)).status, 200);
  const entries = await getCardActivity("fifth");
  assert.equal(entries.length, 1);
  assert.deepEqual({ ...entries[0], id: undefined },
    { id: undefined, kind: "status", from: "Unknown", to: "Done", at: completed_at });
  assert.equal((await send(missingActivity)).status, 200);
  assert.deepEqual(await getCardActivity("fifth"), entries);
  assert.deepEqual(writes.slice(2), [{ id: "first", properties: { Completed: { date: { start: "2025-02-09" } } } }]);
});
