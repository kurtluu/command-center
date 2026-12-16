import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { isRunning, runReadyAutoCards, startRun } from "../src/lib/agents.ts";
import { recordTransition } from "../src/lib/board-activity.ts";

test("auto-runs only new This week Auto cards and never automatically repeats a delivery", async t => {
  const activity = mkdtempSync(join(tmpdir(), "cc-auto-run-"));
  const env = {
    COMMAND_CENTER_ACTIVITY_DIR: activity,
    COMMAND_CENTER_CONFIG: "config/command-center.example.json",
    GOOGLE_TOKEN_PATH: undefined,
    NOTION_TOKEN: "stub-notion",
    EMMY_WEBHOOK_URL: "https://webhook.example.test/run",
    EMMY_WEBHOOK_SECRET: "stub-webhook",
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
  function add(id, state = "This week", agent = "Auto", result = "") {
    const page = {
      id,
      parent: { data_source_id: tasks },
      url: `https://www.notion.so/${id}`,
      last_edited_time: new Date().toISOString(),
      properties: {
        Name: { title: [{ plain_text: "Triage tasks" }] },
        Agent: { select: { name: agent } },
        Status: status(state),
        Request: text("Find the highest-priority task."),
        Result: text(result),
      },
    };
    cards.set(id, page);
    return page;
  }
  const ready = add("ready");
  const rejected = add("rejected");
  const stale = add("stale", "In progress");
  const manual = add("manual", "To-Do's");
  add("other-agent", "This week", "Linus");
  add("waiting", "Waiting");
  add("done", "Done");
  add("old-result", "This week", "Auto", "A previous result");
  add("old-run");
  recordTransition("oldrun", false, "This week", "Running");
  recordTransition("ready", false, "To-Do's", "This week");

  const deliveries = [];
  const writes = [];
  const queries = [];
  let releaseWebhooks;
  const holdWebhooks = new Promise(resolve => { releaseWebhooks = resolve; });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url) === env.EMMY_WEBHOOK_URL) {
      const payload = JSON.parse(init.body);
      assert.equal(init.headers["X-Webhook-Secret"], env.EMMY_WEBHOOK_SECRET);
      assert.equal(cards.get(payload.card_id).properties.Status.status.name, "Running");
      deliveries.push(payload);
      await holdWebhooks;
      return new Response(null, { status: payload.card_id === rejected.id ? 503 : 202 });
    }
    const id = String(url).split("/pages/")[1];
    if (id) {
      const card = cards.get(id);
      assert.ok(card);
      if (init.method === "PATCH") {
        const { properties } = JSON.parse(init.body);
        writes.push([id, properties.Status.status.name]);
        Object.assign(card.properties, properties);
      }
      return Response.json(card);
    }
    if (!String(url).includes(tasks)) return Response.json({ results: [], has_more: false });
    const { filter } = JSON.parse(init.body);
    queries.push(filter);
    const results = filter.and
      ? [...cards.values()].filter(card => card.properties.Status.status.name === "This week"
        && card.properties.Agent.select.name === "Auto").concat(stale)
      : [...cards.values()];
    return Response.json({ results, has_more: false });
  });

  delete process.env.EMMY_WEBHOOK_SECRET;
  await runReadyAutoCards();
  assert.deepEqual(queries, [], "don't scan if the webhook is unconfigured");
  process.env.EMMY_WEBHOOK_SECRET = env.EMMY_WEBHOOK_SECRET;

  await Promise.all([runReadyAutoCards(), runReadyAutoCards()]);
  assert.deepEqual(queries[0], { and: [
    { property: "Status", status: { equals: "This week" } },
    { property: "Agent", select: { equals: "Auto" } },
  ] });
  assert.deepEqual(deliveries.map(d => d.card_id).sort(), ["ready", "rejected"]);
  assert.equal(isRunning(ready.id), true);
  releaseWebhooks();

  async function waitForRun(id) {
    for (let i = 0; i < 100 && isRunning(id); i++) await setTimeout(10);
    assert.equal(isRunning(id), false);
  }
  await Promise.all([waitForRun(ready.id), waitForRun(rejected.id)]);
  for (const page of [ready, rejected]) {
    assert.deepEqual(writes.filter(([id]) => id === page.id).map(([, state]) => state), ["Running", "Waiting"]);
    page.properties.Status = status("This week");
    page.properties.Result = text("");
    const key = createHash("sha256").update(page.id).digest("hex");
    rmSync(join(activity, `${key}.jsonl`));
  }
  await runReadyAutoCards();
  assert.equal(deliveries.length, 2, "the on-disk claim alone suppresses redispatch");

  await startRun(manual.id);
  await waitForRun(manual.id);
  assert.equal(deliveries.length, 3);
  function comparable({ card_id, sent_at, pull_request_marker, request, metadata, ...payload }) {
    assert.ok(card_id);
    assert.equal(new Date(sent_at).toISOString(), sent_at);
    return { ...payload, ...metadata, notion_url: undefined, request: request.replace(pull_request_marker, "(marker)") };
  }
  const automatic = deliveries.find(d => d.card_id === ready.id);
  assert.equal(automatic.routing, "auto");
  assert.deepEqual(comparable(automatic), comparable(deliveries.at(-1)));
});
