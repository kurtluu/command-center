import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { boardOrchestrator, isRunning, startAutoRunLoop } from "../src/lib/agents.ts";
import { recordTransition } from "../src/lib/board-activity.ts";
import { handleBoardHeartbeat } from "../src/lib/board-heartbeat.ts";

test("aifred is the default scheduler; Linus and off are explicit and the legacy opt-out wins", () => {
  assert.equal(boardOrchestrator({}), "aifred");
  assert.equal(boardOrchestrator({ BOARD_ORCHESTRATOR: "linus" }), "linus");
  assert.equal(boardOrchestrator({ BOARD_ORCHESTRATOR: "off" }), "off");
  assert.equal(boardOrchestrator({ BOARD_ORCHESTRATOR: "typo" }), "off");
  assert.equal(boardOrchestrator({ BOARD_ORCHESTRATOR: "linus", BOARD_AUTO_RUN: "off" }), "off");
});

test("authenticated aifred heartbeat lists and claims only unrun This week Auto cards", async t => {
  const activity = mkdtempSync(join(tmpdir(), "cc-heartbeat-"));
  const env = {
    COMMAND_CENTER_ACTIVITY_DIR: activity,
    COMMAND_CENTER_CONFIG: "config/command-center.example.json",
    NOTION_TOKEN: "stub-notion",
    EMMY_WEBHOOK_URL: "https://webhook.example.test/run",
    EMMY_WEBHOOK_SECRET: "stub-webhook",
    BOARD_API_SECRET: "stub-dispatch",
    BOARD_HEARTBEAT_SECRET: "stub-heartbeat",
    BOARD_ORCHESTRATOR: undefined,
    BOARD_AUTO_RUN: undefined,
  };
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  function setEnv(values) {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  setEnv(env);
  t.after(() => {
    setEnv(saved);
    rmSync(activity, { recursive: true, force: true });
  });

  const tasks = "YOUR_TASKS_DATA_SOURCE_ID";
  const status = name => ({ status: { name } });
  const text = value => ({ rich_text: value ? [{ plain_text: value }] : [] });
  const cards = new Map();
  function add(title, state = "This week", agent = "Auto", result = "") {
    const id = `12345678-1234-1234-1234-${String(cards.size).padStart(12, "0")}`;
    const page = {
      id,
      parent: { data_source_id: tasks },
      last_edited_time: "2026-12-01T12:00:00Z",
      properties: {
        Name: { title: [{ plain_text: title }] },
        Agent: { select: agent ? { name: agent } : null },
        Status: status(state),
        Request: text("Prepare a draft."),
        Result: text(result),
      },
    };
    cards.set(id, page);
    return page;
  }
  const ready = add("Ready");
  const stale = add("Starts eligible");
  const inProgress = add("Make aifred the board orchestrator", "In progress", null);
  add("Waiting", "Waiting");
  add("Already assigned", "This week", "Hermes");
  add("Old result", "This week", "Auto", "Previous result");
  const oldRun = add("Old run");
  recordTransition(oldRun.id.replaceAll("-", ""), false, "This week", "Running");

  let queries = 0;
  const writes = [];
  const deliveries = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url) === env.EMMY_WEBHOOK_URL) {
      deliveries.push(JSON.parse(init.body));
      return new Response(null, { status: 202 });
    }
    if (String(url).includes(`/data_sources/${tasks}/query`)) {
      queries++;
      return Response.json({ results: [...cards.values()], has_more: false });
    }
    const id = String(url).split("/pages/")[1];
    const card = cards.get(id);
    assert.ok(card);
    if (init.method === "PATCH") {
      const { properties } = JSON.parse(init.body);
      writes.push({ id, properties });
      Object.assign(card.properties, properties);
    }
    return Response.json(card);
  });

  function request(body, token = env.BOARD_HEARTBEAT_SECRET) {
    return handleBoardHeartbeat(new Request("http://localhost/api/board/heartbeat", {
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
      method: body === undefined ? "GET" : "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
  }

  startAutoRunLoop();
  assert.equal((await request(undefined, "")).status, 401);
  assert.equal((await request({ id: ready.id, agent: "Linus" }, env.BOARD_API_SECRET)).status, 401);
  process.env.BOARD_AUTO_RUN = "off";
  assert.equal((await request()).status, 503);
  delete process.env.BOARD_AUTO_RUN;
  process.env.BOARD_ORCHESTRATOR = "linus";
  assert.equal((await request()).status, 503);
  delete process.env.BOARD_ORCHESTRATOR;
  assert.equal(queries, 0, "no Notion query from disabled routes or the old server loop");

  const listed = await request();
  assert.equal(listed.status, 200);
  assert.equal(listed.headers.get("cache-control"), "no-store");
  const { cards: candidates, agents } = await listed.json();
  assert.deepEqual(candidates.map(({ id }) => id), [ready.id, stale.id]);
  assert.equal(candidates[0].request, "Prepare a draft.");
  assert.ok(agents.includes("Hermes"));
  assert.ok(agents.includes("Linus"));
  assert.deepEqual(writes, [], "listing candidates does not change the board");

  stale.properties.Status = status("In progress");
  assert.equal((await request({ id: stale.id, agent: "Linus", version: candidates[1].version })).status, 409);
  assert.equal((await request({ id: inProgress.id, agent: "Linus", version: candidates[0].version })).status, 409);
  assert.equal((await request({ id: ready.id, agent: "Auto", version: candidates[0].version })).status, 400);
  delete process.env.EMMY_WEBHOOK_SECRET;
  assert.equal((await request({ id: ready.id, agent: "Linus", version: candidates[0].version })).status, 400);
  process.env.EMMY_WEBHOOK_SECRET = env.EMMY_WEBHOOK_SECRET;
  assert.equal((await request({ id: ready.id, agent: "Linus" })).status, 400, "POST requires a version");

  ready.properties.Request = text("Prepare the revised draft.");
  const outdated = await request({ id: ready.id, agent: "Linus", version: candidates[0].version });
  assert.equal(outdated.status, 409);
  assert.match((await outdated.json()).error, /has changed/);
  assert.deepEqual(writes, []);
  assert.deepEqual(deliveries, []);

  const { cards: [revised] } = await (await request()).json();
  assert.equal(revised.id, ready.id);
  assert.notEqual(revised.version, candidates[0].version);

  let reviewed = revised;
  const editedAt = ready.last_edited_time;
  for (const [property, value, field, expected] of [
    ["Due", { date: { start: "2026-12-17" } }, "due", "2026-12-17"],
    ["Priority", { select: { name: "High" } }, "priority", "High"],
  ]) {
    ready.properties[property] = value;
    const staleDecision = await request({ id: ready.id, agent: "Linus", version: reviewed.version });
    assert.equal(staleDecision.status, 409, `${property} changed within the same Notion timestamp`);
    const { cards: [updated] } = await (await request()).json();
    assert.equal(updated[field], expected);
    assert.notEqual(updated.version, reviewed.version);
    reviewed = updated;
  }
  assert.equal(ready.last_edited_time, editedAt);
  assert.deepEqual(writes, []);
  assert.deepEqual(deliveries, []);

  const input = { id: ready.id, agent: "Linus", version: reviewed.version };
  const [first, duplicate] = await Promise.all([request(input), request(input)]);
  assert.deepEqual([first.status, duplicate.status], [200, 409]);
  for (let i = 0; i < 100 && isRunning(ready.id); i++) await setTimeout(10);
  assert.equal(isRunning(ready.id), false);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].card_id, ready.id);
  assert.equal(deliveries[0].routing, undefined, "aifred already made the routing decision");
  assert.match(deliveries[0].request, /Prepare the revised draft/);
  assert.match(deliveries[0].request, /Card: ccpr/);
  assert.deepEqual(writes.map(({ id, properties }) => [id, properties.Status.status.name, properties.Agent?.select.name]), [
    [ready.id, "Running", "Linus"],
    [ready.id, "Waiting", undefined],
  ]);

  ready.properties.Status = status("This week");
  ready.properties.Agent.select.name = "Auto";
  ready.properties.Result = text("");
  assert.deepEqual((await (await request()).json()).cards, []);
  assert.equal((await request(input)).status, 409);
  assert.equal(deliveries.length, 1);
});
