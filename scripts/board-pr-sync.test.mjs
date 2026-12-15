import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getCardActivity, syncMergedPullRequests } from "../src/lib/board.ts";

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
  const githubCalls = [];
  const writes = [];
  const log = t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.startsWith("https://api.github.com/")) {
      assert.equal(init.headers.authorization, "Bearer stub-github");
      assert.equal(init.redirect, "error");
      assert.match(url, /^https:\/\/api\.github\.com\/repos\/example\/repo\/pulls\/\d+$/);
      const number = Number(url.split("/").at(-1));
      githubCalls.push(number);
      if (number === 1) return new Response("not found", { status: 404 });
      if (number === 2) return Response.json({ state: "open", merged: false });
      if (number === 3) return Response.json({ state: "closed", merged: false });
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
      writes.push(row.id);
      assert.deepEqual(properties, {
        Status: { status: { name: "Done" } },
        Completed: { date: { start: new Date().toISOString().slice(0, 10) } },
      });
      Object.assign(row.properties, properties);
    }
    return Response.json(row);
  });

  await syncMergedPullRequests("stub-github");
  assert.deepEqual(githubCalls, [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(writes, ["merged-waiting", "merged-review"]);
  assert.match(log.mock.calls[0].arguments[1].message, /GitHub HTTP 404/);
  const status = async id => (await getCardActivity(id)).map(e => [e.kind, e.from, e.to]);
  assert.deepEqual(await status("merged-waiting"), [["status", "Waiting", "Done"]]);
  assert.deepEqual(await status("merged-review"), [["status", "Needs review", "Done"]]);
  await syncMergedPullRequests("stub-github");
  assert.deepEqual(writes, ["merged-waiting", "merged-review"]);
});
