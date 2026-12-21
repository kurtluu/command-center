import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { configuredRoutableAgents, isRunning, startRun } from "../src/lib/agents.ts";
import { latestResult, listBoardRuns } from "../src/lib/board-runs.ts";
import { getBoard, getCardActivity, syncMergedPullRequests } from "../src/lib/board.ts";
import { emmyPrMarker, newEmmyPrMarker } from "../src/lib/emmy-pr.ts";

const webhook = "https://orca.example.test/hooks/example/not-a-real-secret";
const webhookKey = "fake-orca-header-key";
const callId = "call_0123456789abcdefghij";
const agent = "Aifred Jr (Orca)";
const pull = "https://github.com/kurtluu/command-center/pull/100";

function fixture(t, receipt, key) {
  const keys = ["COMMAND_CENTER_CONFIG", "COMMAND_CENTER_ACTIVITY_DIR", "GOOGLE_TOKEN_PATH",
    "GITHUB_TOKEN", "NOTION_TOKEN", "ORCA_AIFRED_JR_WEBHOOK_URL", "ORCA_AIFRED_JR_WEBHOOK_KEY"];
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const dir = mkdtempSync(join(tmpdir(), "cc-orca-bot-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });
  const cfg = JSON.parse(readFileSync("config/command-center.example.json", "utf8"));
  cfg.board.agents.resultsDir = dir;
  process.env.COMMAND_CENTER_CONFIG = join(dir, "config.json");
  writeFileSync(process.env.COMMAND_CENTER_CONFIG, JSON.stringify(cfg));
  process.env.COMMAND_CENTER_ACTIVITY_DIR = dir;
  process.env.NOTION_TOKEN = "stub-notion-token";
  process.env.ORCA_AIFRED_JR_WEBHOOK_URL = webhook;
  if (key === undefined) delete process.env.ORCA_AIFRED_JR_WEBHOOK_KEY;
  else process.env.ORCA_AIFRED_JR_WEBHOOK_KEY = key;
  delete process.env.GOOGLE_TOKEN_PATH;
  delete process.env.GITHUB_TOKEN;

  const id = "aifred-jr-card";
  const page = {
    id, url: "https://www.notion.so/" + id, last_edited_time: new Date().toISOString(),
    parent: { data_source_id: cfg.board.notion.tasks },
    properties: {
      Name: { title: [{ plain_text: "Fix board copy" }] },
      Agent: { select: { name: agent } },
      Request: { rich_text: [{ plain_text: "Update the empty board message." }] },
      Status: { status: { name: "This week" } },
      "Pull Request": { type: "url", url: null },
    },
  };
  const requests = [];
  const writes = [];
  const authorization = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url) === webhook) {
      assert.equal(init.method, "POST");
      assert.equal(init.headers["Content-Type"], "application/json");
      assert.equal(init.redirect, "manual");
      assert.ok(init.signal instanceof AbortSignal);
      authorization.push(new Headers(init.headers).get("Authorization"));
      requests.push(JSON.parse(init.body));
      return receipt();
    }
    if (String(url).startsWith("https://api.github.com/search/issues?")) {
      const marker = emmyPrMarker(id, page.properties.Result.rich_text[0].text.content);
      assert.match(new URL(url).searchParams.get("q"), /user:kurtluu/);
      assert.ok(new URL(url).searchParams.get("q").includes(marker.slice("Card: ".length)));
      return Response.json({ items: [{ html_url: pull, body: marker, pull_request: {} }], total_count: 1, incomplete_results: false });
    }
    if (String(url) === "https://api.github.com/repos/kurtluu/command-center/pulls/100") {
      return Response.json({ state: "closed", merged: true });
    }
    assert.ok(String(url).startsWith("https://api.notion.com/"));
    if (init?.method === "PATCH") {
      const { properties } = JSON.parse(init.body);
      Object.assign(page.properties, properties);
      writes.push(properties);
      return Response.json(page);
    }
    if (String(url).endsWith(`/pages/${id}`)) return Response.json(page);
    return Response.json({ results: String(url).includes(cfg.board.notion.tasks) ? [page] : [], has_more: false });
  });
  return { id, page, requests, writes, authorization };
}

async function runToWaiting(id, followUp) {
  await startRun(id, followUp);
  for (let i = 0; i < 100 && isRunning(id); i++) await setTimeout(10);
  assert.equal(isRunning(id), false);
  const board = await getBoard();
  const card = board.cards.find(card => card.id === id);
  assert.equal(card.status, "Waiting");
  const [run] = listBoardRuns(false);
  assert.equal(run.agent, agent);
  assert.ok(!JSON.stringify(board).includes(webhook));
  assert.ok(!latestResult(id).text.includes(webhook));
  assert.ok(!JSON.stringify(board).includes(webhookKey));
  assert.ok(!latestResult(id).text.includes(webhookKey));
  return { card, run };
}

test("Aifred Jr queues a manual card, saves the call ID, and lets the board track the PR", async t => {
  const { id, page, requests, writes, authorization } = fixture(t, () => Response.json({ status: "queued", callId }));
  assert.ok(!configuredRoutableAgents().includes(agent));
  assert.equal((await getBoard()).aifredJrRunEnabled, true);
  const { card, run } = await runToWaiting(id);
  const prMarker = emmyPrMarker(id, card.result);
  assert.ok(prMarker);
  assert.deepEqual(requests, [{ cardId: id, request: "Update the empty board message.", prMarker }]);
  assert.deepEqual(authorization, [null]);
  assert.equal(run.orcaCallId, callId);
  assert.equal(run.status, "dispatched");
  assert.deepEqual(writes.map(write => write.Status.status.name), ["Running", "Waiting"]);
  assert.ok((await getCardActivity(id)).some(entry => entry.kind === "status" && entry.reason === "dispatched"));
  await syncMergedPullRequests("stub-github-token", "kurtluu");
  assert.equal(page.properties["Pull Request"].url, pull);
  assert.equal(page.properties.Status.status.name, "Done");
});

function previousRun(page, linked) {
  const marker = newEmmyPrMarker(page.id);
  page.properties.Status.status.name = "Waiting";
  page.properties.Result = { rich_text: [{ text: { content: `Previously queued.\n${marker}` } }] };
  if (linked) page.properties["Pull Request"].url = pull;
  return marker;
}

for (const linked of [true, false]) {
  test(`Aifred Jr preserves the previous ${linked ? "PR link" : "discovery marker"} when a rerun fails`, async t => {
    const { id, page } = fixture(t, () => linked
      ? Response.json({ status: "duplicate", callId })
      : new Response(null, { status: 503 }));
    const marker = previousRun(page, linked);
    const { card, run } = await runToWaiting(id, linked ? undefined : "Try this follow-up.");
    assert.equal(run.status, "failed");
    assert.match(card.result, linked ? /duplicate/ : /HTTP 503/);
    assert.equal(page.properties["Pull Request"].url, linked ? pull : null);
    assert.equal(emmyPrMarker(id, card.result), marker);
    await syncMergedPullRequests("stub-github-token", "kurtluu");
    assert.equal(page.properties["Pull Request"].url, pull);
    assert.equal(page.properties.Status.status.name, "Done");
  });
}

test("Aifred Jr keeps a failed rerun from Done in Waiting after PR sync", async t => {
  const { id, page } = fixture(t, () => Response.json({ status: "paused", callId }));
  previousRun(page, true);
  await syncMergedPullRequests("stub-github-token", "kurtluu");
  assert.equal(page.properties.Status.status.name, "Done");

  const { run } = await runToWaiting(id);
  assert.equal(run.status, "failed");
  await syncMergedPullRequests("stub-github-token", "kurtluu");
  assert.equal(page.properties.Status.status.name, "Waiting");
  assert.equal(page.properties["Pull Request"].url, null);
  const result = page.properties.Result.rich_text[0].text.content;
  assert.match(result, /Run failed: The Orca webhook is paused/);
  assert.equal(emmyPrMarker(id, result), null);
});

test("Aifred Jr replaces previous PR tracking only after a rerun is queued", async t => {
  let linkAtDispatch;
  let markerAtDispatch;
  const { id, page, requests } = fixture(t, () => {
    linkAtDispatch = page.properties["Pull Request"].url;
    markerAtDispatch = emmyPrMarker(id, page.properties.Result.rich_text[0]?.text.content ?? "");
    return Response.json({ status: "queued", callId });
  });
  const oldMarker = previousRun(page, true);
  const { card, run } = await runToWaiting(id);
  assert.equal(linkAtDispatch, pull);
  assert.equal(markerAtDispatch, oldMarker);
  assert.equal(run.status, "dispatched");
  assert.equal(page.properties["Pull Request"].url, null);
  assert.notEqual(requests[0].prMarker, oldMarker);
  assert.equal(emmyPrMarker(id, card.result), requests[0].prMarker);
});

test("Aifred Jr sends the configured key only in the Bearer authorization header", async t => {
  const { id, requests, authorization } = fixture(t, () => Response.json({ status: "queued", callId }), webhookKey);
  const { run } = await runToWaiting(id);
  assert.equal(run.status, "dispatched");
  assert.deepEqual(authorization, [`Bearer ${webhookKey}`]);
  assert.ok(!JSON.stringify(requests).includes(webhookKey));
});

for (const [status, message] of [
  ["duplicate", /duplicate/],
  ["ignored", /ignored/],
  ["paused", /paused/],
]) {
  test(`Aifred Jr records a ${status} receipt without arming PR tracking`, async t => {
    const { id } = fixture(t, () => Response.json({ status, callId }));
    const { card, run } = await runToWaiting(id);
    assert.match(card.result, message);
    assert.equal(run.orcaCallId, callId);
    assert.equal(run.status, "failed");
    assert.equal(emmyPrMarker(id, card.result), null);
  });
}

for (const [scenario, response, message] of [
  ["non-200", () => new Response(`${webhook} ${webhookKey}`, { status: 202 }), /returned HTTP 202/],
  ["network error", () => { throw new Error(`Failed to fetch ${webhook} with ${webhookKey}`); }, /Couldn't reach the Aifred Jr webhook/],
  ["invalid receipt", () => Response.json({ status: "queued", callId: webhook }), /invalid webhook receipt/],
]) {
  test(`Aifred Jr reports ${scenario} without exposing the URL or key`, async t => {
    const logs = t.mock.method(console, "error", () => {});
    const { id } = fixture(t, response, webhookKey);
    const { card, run } = await runToWaiting(id);
    assert.match(card.result, message);
    assert.equal(run.orcaCallId, undefined);
    assert.equal(run.status, "failed");
    assert.equal(emmyPrMarker(id, card.result), null);
    assert.ok(!JSON.stringify(logs.mock.calls.map(call => call.arguments.map(String))).includes(webhookKey));
  });
}
