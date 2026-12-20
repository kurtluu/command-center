import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getBoard, getCardActivity, syncMergedPullRequests } from "../src/lib/board.ts";
import { EMMY_DISPATCH_CONFIRMATION, LINUS_DISPATCH_CONFIRMATION, newEmmyPrMarker } from "../src/lib/emmy-pr.ts";

test("board returns validated PR links and verified GitHub states for agent cards", async t => {
  const env = {
    NOTION_TOKEN: "stub-notion",
    GITHUB_TOKEN: "stub-github",
    COMMAND_CENTER_CONFIG: "config/command-center.example.json",
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const pr = number => `https://github.com/Example/Board/pull/${number}`;
  const card = (id, agent, status, url) => ({
    id, last_edited_time: new Date().toISOString(),
    properties: {
      Agent: { select: { name: agent } },
      Status: { status: { name: status } },
      "Pull Request": { url },
    },
  });
  const cards = [
    card("open", "Linus", "Waiting", pr(1)),
    card("same-pr", "Emmy", "Needs review", `${pr(1)}?tab=checks`),
    card("merged", "Linus", "Done", pr(2)),
    card("closed", "Linus", "Done", pr(3)),
    card("unavailable", "Linus", "Waiting", pr(4)),
    card("lookalike", "Linus", "Waiting", "https://github.com.example.test/Example/Board/pull/5"),
    card("unlinked", "Linus", "Waiting", null),
    card("task", null, "Waiting", pr(6)),
  ];
  const requests = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.startsWith("https://api.notion.com/")) {
      return Response.json({ results: url.includes("YOUR_TASKS_DATA_SOURCE_ID") ? cards : [], has_more: false });
    }
    assert.equal(init.headers.authorization, "Bearer stub-github");
    const number = Number(url.split("/").at(-1));
    requests.push(number);
    if (number === 4) return new Response(null, { status: 404 });
    return Response.json({ state: number === 1 ? "open" : "closed", merged: number === 2 });
  });

  const [first, second] = await Promise.all([getBoard(), getBoard()]);
  for (const board of [first, second]) {
    const links = Object.fromEntries(board.cards.map(c => [c.id, c.pullRequest]));
    assert.deepEqual(links, {
      open: { url: pr(1), number: "1", state: "open" },
      "same-pr": { url: `${pr(1)}?tab=checks`, number: "1", state: "open" },
      merged: { url: pr(2), number: "2", state: "merged" },
      closed: { url: pr(3), number: "3", state: "closed" },
      unavailable: { url: pr(4), number: "4", state: undefined },
      lookalike: undefined, unlinked: undefined, task: undefined,
    });
  }
  assert.deepEqual(requests, [1, 2, 3, 4]);
  delete process.env.GITHUB_TOKEN;
  assert.deepEqual((await getBoard()).cards[0].pullRequest, { url: pr(1), number: "1", state: undefined });
  assert.deepEqual(requests, [1, 2, 3, 4]);
});

test("only a verified merge moves a still-linked review card to Done", async t => {
  const tasks = "YOUR_TASKS_DATA_SOURCE_ID";
  const config = "config/command-center.example.json";
  const activity = mkdtempSync(join(tmpdir(), "cc-pr-sync-"));
  t.after(() => rmSync(activity, { recursive: true, force: true }));
  const env = { NOTION_TOKEN: "stub-notion", COMMAND_CENTER_CONFIG: config, COMMAND_CENTER_ACTIVITY_DIR: activity };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const pr = number => `https://github.com/Example/Repo/pull/${number}`;
  const page = (id, status, url) => ({
    id,
    parent: { data_source_id: tasks },
    properties: {
      Status: { status: { name: status } },
      ...(url ? { "Pull Request": { url } } : {}),
    },
  });
  const emmyPage = (id, status = "Waiting", result) => {
    const row = page(id, status);
    const marker = newEmmyPrMarker(id);
    const properties = {
      Agent: { select: { name: "Emmy" } },
      Result: { rich_text: [{ plain_text: result ?? `${EMMY_DISPATCH_CONFIRMATION}\n${marker}` }] },
      "Pull Request": { type: "url", url: null },
    };
    return { ...row, marker, properties: { ...row.properties, ...properties } };
  };
  const pages = [
    page("unavailable", "Waiting", pr(1)),
    page("open", "Needs review", pr(2)),
    page("closed", "Waiting", pr(3)),
    page("merged-waiting", "Waiting", pr(4)),
    page("merged-review", "Needs review", `${pr(5)}?tab=checks#top`),
    page("moved-while-checking", "Waiting", pr(6)),
    page("relinked-while-checking", "Needs review", pr(7)),
    page("not-a-pr", "Waiting", "https://github.com/example/repo/issues/8"),
    page("lookalike", "Waiting", "https://github.com.example.test/example/repo/pull/9"),
    page("unlinked", "Waiting"),
    page("already-done", "Done", pr(10)),
  ];
  const autoOpen = emmyPage("emmy-open");
  const autoMerged = emmyPage("emmy-merged", "Needs review");
  autoMerged.properties.Agent.select.name = "Linus";
  autoMerged.properties.Result.rich_text[0].plain_text = `${LINUS_DISPATCH_CONFIRMATION}\n${autoMerged.marker}`;
  const autoAmbiguous = emmyPage("emmy-ambiguous");
  const autoPartial = emmyPage("emmy-partial");
  const autoStale = emmyPage("emmy-stale");
  const localRepo = emmyPage("local-claude", "Needs review");
  localRepo.properties.Agent.select.name = "Claude Code";
  localRepo.properties.Result.rich_text[0].plain_text = `Opened PR.\n\n${localRepo.marker}\n\nFull result: /tmp/run.md`;
  const failed = emmyPage("emmy-failed", "Waiting", "Run failed.");
  const searchCases = [autoOpen, autoMerged, autoAmbiguous, autoPartial, autoStale, localRepo];
  pages.push(...searchCases, failed);
  const githubCalls = [];
  const searchCalls = [];
  const linkWrites = [];
  const writes = [];
  let pr11Merged = false;
  const log = t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.startsWith("https://api.github.com/")) {
      assert.equal(init.headers.authorization, "Bearer stub-github");
      assert.equal(init.redirect, "error");
      const parsed = new URL(url);
      if (parsed.pathname === "/search/issues") {
        const row = searchCases.find(p => parsed.searchParams.get("q") === `is:pr in:body user:Example "${p.marker.slice(6)}"`);
        assert.ok(row, "the query is scoped to the configured owner and contains the exact marker token");
        searchCalls.push(row.id);
        const hit = (html_url, body = row.marker) => ({ html_url, body, pull_request: {} });
        let items = [];
        if (row === autoOpen) items = [hit(pr(11)), hit(pr(100), `Quoted ${row.marker}`), hit("https://github.com/not-example/repo/pull/101")];
        if (row === autoMerged) items = [hit(pr(12), `Summary\r\n\r\n${row.marker}\r\n`)];
        if (row === autoAmbiguous) items = [hit(pr(13)), hit(pr(14))];
        if (row === autoPartial) items = [hit(pr(15))];
        if (row === autoStale) {
          items = [hit(pr(16))];
          row.properties.Result.rich_text[0].plain_text = `${EMMY_DISPATCH_CONFIRMATION}\n${newEmmyPrMarker(row.id)}`;
        }
        if (row === localRepo) items = [hit(pr(17), `Local fix\n\n${row.marker}\n`)];
        return Response.json({ items, total_count: items.length, incomplete_results: row === autoPartial });
      }
      assert.match(url, /^https:\/\/api\.github\.com\/repos\/example\/repo\/pulls\/\d+$/);
      const number = Number(url.split("/").at(-1));
      githubCalls.push(number);
      if (number === 1) return new Response("not found", { status: 404 });
      if (number === 2) return Response.json({ state: "open", merged: false });
      if (number === 3) return Response.json({ state: "closed", merged: false });
      if (number === 11) return Response.json({ state: pr11Merged ? "closed" : "open", merged: pr11Merged });
      if (number === 6) pages.find(p => p.id === "moved-while-checking").properties.Status.status.name = "In progress";
      if (number === 7) pages.find(p => p.id === "relinked-while-checking").properties["Pull Request"].url = pr(2);
      return Response.json({ state: "closed", merged: true });
    }
    if (url === `https://api.notion.com/v1/data_sources/${tasks}/query`) {
      assert.deepEqual(JSON.parse(init.body).filter, {
        or: ["Waiting", "Needs review"].map(equals => ({ property: "Status", status: { equals } })),
      });
      return Response.json({ results: pages, has_more: false });
    }
    assert.match(url, /^https:\/\/api\.notion\.com\/v1\/pages\//);
    const row = pages.find(p => url.endsWith(`/${p.id}`));
    assert.ok(row);
    if (init.method === "PATCH") {
      const { properties } = JSON.parse(init.body);
      if (properties["Pull Request"]) {
        const link = properties["Pull Request"].url;
        linkWrites.push([row.id, link]);
        row.properties["Pull Request"].url = link;
        return Response.json(row);
      }
      writes.push(row.id);
      assert.deepEqual(properties, {
        Status: { status: { name: "Done" } },
        Completed: { date: { start: new Date().toISOString().slice(0, 10) } },
      });
      Object.assign(row.properties, properties);
    }
    return Response.json(row);
  });

  await syncMergedPullRequests("stub-github", "Example");
  assert.deepEqual(githubCalls, [1, 2, 3, 4, 5, 6, 7, 11, 12, 17]);
  assert.deepEqual(searchCalls, searchCases.map(p => p.id));
  assert.deepEqual(linkWrites, [[autoOpen.id, pr(11)], [autoMerged.id, pr(12)], [localRepo.id, pr(17)]]);
  assert.deepEqual(writes, ["merged-waiting", "merged-review", autoMerged.id, localRepo.id]);
  assert.equal(autoOpen.properties.Status.status.name, "Waiting");
  assert.match(log.mock.calls[0].arguments[1].message, /GitHub HTTP 404/);
  const status = async id => (await getCardActivity(id)).map(e => [e.kind, e.from, e.to]);
  assert.deepEqual(await status("merged-waiting"), [["status", "Waiting", "Done"]]);
  assert.deepEqual(await status("merged-review"), [["status", "Needs review", "Done"]]);
  await syncMergedPullRequests("stub-github", "");
  assert.deepEqual(writes, ["merged-waiting", "merged-review", autoMerged.id, localRepo.id]);
  pr11Merged = true;
  await syncMergedPullRequests("stub-github", "");
  assert.deepEqual(writes, ["merged-waiting", "merged-review", autoMerged.id, localRepo.id, autoOpen.id]);
  assert.deepEqual(await status(autoOpen.id), [["status", "Waiting", "Done"]]);
  assert.deepEqual(await status(autoMerged.id), [["status", "Needs review", "Done"]]);
  assert.deepEqual(searchCalls, searchCases.map(p => p.id));
});
