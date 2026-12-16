import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { startRun, isRunning } from "../src/lib/agents.ts";
import { getAgentCard, getCardActivity, setAgentState, syncMergedPullRequests } from "../src/lib/board.ts";
import { LINUS_DISPATCH_CONFIRMATION, newEmmyPrMarker } from "../src/lib/emmy-pr.ts";

test("Linus dispatch works for both Notion agent names using the Emmy webhook settings", async t => {
  const secret = "stub-secret";
  const card = {
    id: "emmy-card",
    url: "https://www.notion.so/emmy-card",
    last_edited_time: new Date().toISOString(),
    properties: {
      Name: { title: [{ plain_text: "Review outline\nPortfolio" }] },
      Agent: { select: { name: "Emmy" } },
      Request: { rich_text: [{ plain_text: "Suggest edits." }] },
      Status: { status: { name: "To-Do's" } },
    },
    parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" },
  };
  const deliveries = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    deliveries.push({ method: req.method, headers: req.headers, body: JSON.parse(Buffer.concat(chunks)) });
    if (req.url === "/ok") {
      res.writeHead(202).end();
    } else if (req.url === "/redirect") {
      res.writeHead(307, { location: "/ok" }).end();
    } else if (req.url === "/disconnect") {
      req.socket.destroy();
    } else {
      res.writeHead(403).end(secret);
    }
  }).listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;

  // Only Notion is mocked; the webhook request goes over HTTP to the local server.
  const liveFetch = globalThis.fetch;
  const writes = [];
  let rejectConfirmation = false;
  let rejectDisarm = false;
  let rejectRestore = false;
  let oldMarker;
  const githubCalls = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (String(url).startsWith("https://api.github.com/")) {
      githubCalls.push(String(url));
      if (String(url).includes("/search/issues")) {
        const items = [ { html_url: "https://github.com/example/repo/pull/1", body: oldMarker, pull_request: {} } ];
        return Response.json({ items, total_count: items.length, incomplete_results: false });
      }
      return Response.json({ state: "closed", merged: true });
    }
    if (!String(url).startsWith("https://api.notion.com/")) return liveFetch(url, init);
    if (init.method === "PATCH") {
      const { properties } = JSON.parse(init.body);
      const status = properties.Status?.status.name;
      writes.push({ status, result: properties.Result?.rich_text[0]?.text.content });
      if (rejectConfirmation && status === "Waiting") return new Response(secret, { status: 503 });
      if (rejectDisarm && !status) return new Response("disarm failed", { status: 503 });
      if (rejectRestore && properties["Pull Request"]?.url) return new Response("restore failed", { status: 503 });
      if (properties["Pull Request"]) {
        if (status) {
          assert.equal(status, "Waiting", "a normal run only clears the PR on confirmation");
          assert.deepEqual(properties["Pull Request"], { url: null });
        }
        properties["Pull Request"] = { type: "url", ...properties["Pull Request"] };
      }
      Object.assign(card.properties, properties);
      return Response.json(card);
    }
    if (url.endsWith(`/pages/${card.id}`)) return Response.json(card);
    return Response.json({
      results: url.includes("YOUR_TASKS_DATA_SOURCE_ID") ? [card] : [],
      has_more: false,
    });
  });
  const vars = ["COMMAND_CENTER_CONFIG", "GOOGLE_TOKEN_PATH", "NOTION_TOKEN", "EMMY_WEBHOOK_URL", "EMMY_WEBHOOK_SECRET", "COMMAND_CENTER_ACTIVITY_DIR"];
  const saved = vars.map(key => process.env[key]);
  t.after(() => vars.forEach((key, i) => {
    if (saved[i] === undefined) delete process.env[key];
    else process.env[key] = saved[i];
  }));
  process.env.COMMAND_CENTER_CONFIG = "config/command-center.example.json";
  const activity = mkdtempSync(join(tmpdir(), "emmy-activity-"));
  process.env.COMMAND_CENTER_ACTIVITY_DIR = activity;
  t.after(() => rmSync(activity, { recursive: true, force: true }));
  delete process.env.GOOGLE_TOKEN_PATH;
  process.env.NOTION_TOKEN = "stub-notion-token";
  process.env.EMMY_WEBHOOK_SECRET = secret;

  async function run(url) {
    process.env.EMMY_WEBHOOK_URL = url;
    writes.length = 0;
    await startRun(card.id);
    for (let i = 0; i < 100 && isRunning(card.id); i++) await setTimeout(10);
    assert.equal(isRunning(card.id), false, "the run finished");
    assert.deepEqual(writes.map(w => w.status), ["Running", "Waiting"]);
    return writes[1].result;
  }

  const oldPull = { type: "url", url: "https://github.com/example/repo/pull/1" };
  const oldResult = "Sent to Emmy — results come back via Emmy.\nCard: historical";
  const displayResult = "Sent to Linus — results come back via Linus.\nCard: historical";
  await setAgentState(card.id, "Waiting", oldResult);
  assert.equal((await getAgentCard(card.id)).agent, "Linus");
  assert.equal((await getAgentCard(card.id)).result, displayResult);
  assert.equal((await getCardActivity(card.id)).find(entry => entry.kind === "result").text, displayResult);
  card.properties["Pull Request"] = oldPull;
  const confirmation = await run(`${base}/ok`);
  assert.equal(card.properties["Pull Request"].url, null, "an accepted run clears the old PR");
  const [{ method, headers, body }] = deliveries;
  assert.equal(method, "POST");
  assert.equal(headers["content-type"], "application/json");
  assert.equal(headers["x-webhook-secret"], secret);
  const { sent_at, ...payload } = body;
  assert.match(payload.pull_request_marker, /^Card: ccpremmycard[a-f0-9]{32}$/);
  assert.equal(confirmation, `Sent to Linus — results come back via Linus.\n${payload.pull_request_marker}`);
  assert.equal(new Date(sent_at).toISOString(), sent_at);
  assert.deepEqual(payload, {
    card_id: card.id,
    title: "Review outline",
    subtitle: "Portfolio",
    request: `Suggest edits.\n\nIf you open a GitHub pull request for this run, include this exact line in its PR body:\n\n${payload.pull_request_marker}`,
    pull_request_marker: payload.pull_request_marker,
    agent: "Emmy",
    metadata: { notion_url: card.url, area: null, project_id: null },
  });

  card.properties["Pull Request"] = oldPull;
  card.properties.Agent.select.name = "Linus";
  assert.equal(await run(`${base}/reject`), "Run failed: Linus webhook returned HTTP 403. Check the webhook settings in Devin.");
  assert.equal(card.properties["Pull Request"].url, oldPull.url, "a rejected rerun keeps the linked PR");
  assert.match(await run(`${base}/redirect`), /HTTP 307/);
  assert.equal(deliveries.length, 3, "redirects are not followed");
  assert.match(await run(""), /Linus isn't configured/);
  delete process.env.EMMY_WEBHOOK_SECRET;
  assert.match(await run(`${base}/ok`), /Linus isn't configured/);
  assert.equal(deliveries.length, 3, "missing configuration sends no request");
  process.env.EMMY_WEBHOOK_SECRET = secret;
  const invalidUrl = "Run failed: Set EMMY_WEBHOOK_URL to a valid HTTPS URL.";
  assert.equal(await run("not-a-url"), invalidUrl);
  assert.equal(await run("http://example.invalid/secret-webhook"), invalidUrl);
  assert.equal(deliveries.length, 3, "invalid URLs send no request");
  assert.equal(await run(`${base}/disconnect`), "Run failed: Couldn't reach the Linus webhook. Check EMMY_WEBHOOK_URL and the server's network connection.");

  rejectConfirmation = true;
  const log = t.mock.method(console, "error", () => {});
  const nextConfirmation = await run(`${base}/ok`);
  const nextMarker = deliveries.at(-1).body.pull_request_marker;
  assert.match(nextMarker, /^Card: ccpremmycard[a-f0-9]{32}$/);
  assert.notEqual(nextMarker, payload.pull_request_marker);
  assert.equal(nextConfirmation, `Sent to Linus — results come back via Linus.\n${nextMarker}`);
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [
    ["Linus accepted the card, but Command Center couldn't save the dispatch confirmation."],
  ]);

  rejectConfirmation = false;
  card.properties["Pull Request"] = { type: "url", url: null };
  await setAgentState(card.id, "Needs review", "Draft outline is ready.");
  const notes = "  Expand the second section.\nKeep it under a page.  ";
  writes.length = 0;
  process.env.EMMY_WEBHOOK_URL = `${base}/reject`;
  await assert.rejects(startRun(card.id, notes), /Linus webhook returned HTTP 403/);
  assert.equal(isRunning(card.id), false);
  assert.deepEqual(writes.map(w => w.status), ["Waiting"], "never leave the Waiting / Needs review column");
  assert.equal((await getAgentCard(card.id)).result, "Draft outline is ready.", "keep the prior result for retry");
  assert.equal((await getCardActivity(card.id)).find(entry => entry.kind === "result").text,
    "Run failed: Linus webhook returned HTTP 403. Check the webhook settings in Devin.");

  writes.length = 0;
  process.env.EMMY_WEBHOOK_URL = `${base}/ok`;
  await startRun(card.id, notes);
  assert.equal(isRunning(card.id), false, "the request resolves only after webhook acceptance");
  assert.deepEqual(writes.map(w => w.status), ["Waiting"]);
  const followUp = deliveries.at(-1).body;
  assert.equal(followUp.card_id, card.id);
  assert.ok(followUp.request.startsWith(
    "Suggest edits.\n\nPrevious run result:\nDraft outline is ready.\n\nFollow-up from the user:\nExpand the second section.\nKeep it under a page.\n\n",
  ));
  assert.notEqual(followUp.pull_request_marker, payload.pull_request_marker);
  assert.equal((await getAgentCard(card.id)).request, "Suggest edits.");

  oldMarker = newEmmyPrMarker(card.id);
  const previousConfirmation = `${LINUS_DISPATCH_CONFIRMATION}\n${oldMarker}`;
  await setAgentState(card.id, "Waiting", previousConfirmation);
  card.properties["Pull Request"] = { ...oldPull };
  process.env.EMMY_WEBHOOK_URL = `${base}/reject`;
  await assert.rejects(startRun(card.id, notes), /Linus webhook returned HTTP 403/);
  assert.equal((await getAgentCard(card.id)).result, previousConfirmation);
  assert.equal(card.properties["Pull Request"].url, oldPull.url);
  await syncMergedPullRequests("stub-github", "example");
  assert.equal((await getAgentCard(card.id)).status, "Done", "the previous PR can still complete the card");
  githubCalls.length = 0;

  card.properties["Pull Request"] = { type: "url", url: null };
  await setAgentState(card.id, "Waiting", previousConfirmation);
  process.env.EMMY_WEBHOOK_URL = "";
  await assert.rejects(startRun(card.id, notes), /Linus isn't configured/);
  assert.equal((await getAgentCard(card.id)).result, previousConfirmation, "restore a marker even without a linked PR");

  card.properties["Pull Request"] = { ...oldPull };
  process.env.EMMY_WEBHOOK_URL = `${base}/reject`;
  rejectRestore = true;
  await assert.rejects(startRun(card.id, notes), /Linus webhook returned HTTP 403/);
  rejectRestore = false;
  await syncMergedPullRequests("stub-github", "example");
  assert.deepEqual(githubCalls, [], "a failed restore leaves the old PR disarmed");

  await setAgentState(card.id, "Waiting", previousConfirmation);
  card.properties["Pull Request"] = { ...oldPull };
  process.env.EMMY_WEBHOOK_URL = `${base}/disconnect`;
  await assert.rejects(startRun(card.id, notes), /Couldn't reach the Linus webhook/);
  await syncMergedPullRequests("stub-github", "example");
  assert.deepEqual(githubCalls, [], "an uncertain delivery leaves the old PR disarmed");
  assert.equal((await getAgentCard(card.id)).status, "Waiting");

  process.env.EMMY_WEBHOOK_URL = `${base}/ok`;
  await setAgentState(card.id, "Waiting", `${LINUS_DISPATCH_CONFIRMATION}\n${oldMarker}`);
  rejectConfirmation = true;
  await startRun(card.id, notes);
  assert.notEqual(deliveries.at(-1).body.pull_request_marker, oldMarker);
  await syncMergedPullRequests("stub-github", "example");
  assert.deepEqual(githubCalls, [], "the old marker must not be searched after a failed confirmation write");
  assert.equal((await getAgentCard(card.id)).status, "Waiting");

  card.properties["Pull Request"] = { ...oldPull };
  await startRun(card.id, notes);
  await syncMergedPullRequests("stub-github", "example");
  assert.deepEqual(githubCalls, [], "the old linked PR must not be checked either");
  assert.equal(card.properties["Pull Request"].url, null);

  rejectConfirmation = false;
  card.properties["Pull Request"] = { ...oldPull };
  rejectDisarm = true;
  const count = deliveries.length;
  await assert.rejects(startRun(card.id, notes), /disarm failed/);
  assert.equal(deliveries.length, count, "don't send a webhook if the old link could not be cleared");
  assert.equal(isRunning(card.id), false);

  for (const notes of ["   ", "a".repeat(4001), null, 123]) {
    await assert.rejects(startRun(card.id, notes), /Follow-up notes must be/);
  }
  card.properties.Status.status.name = "Done";
  await assert.rejects(startRun(card.id, "Try it again."), /only available for cards in Waiting/);
});
