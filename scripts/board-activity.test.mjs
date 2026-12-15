import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { isRunning, savedResult, startRun } from "../src/lib/agents.ts";
import { addCardComment, getBoard, getCardActivity, moveCard } from "../src/lib/board.ts";

function useBoardConfig(t) {
  const dir = mkdtempSync(join(tmpdir(), "board-activity-"));
  const env = { NOTION_TOKEN: "stub", COMMAND_CENTER_CONFIG: join(dir, "config.json"), COMMAND_CENTER_ACTIVITY_DIR: join(dir, "activity") };
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const config = JSON.parse(readFileSync("config/command-center.example.json", "utf8"));
  const command = join(dir, "agent");
  Object.assign(config.board.agents, { vaultDir: dir, resultsDir: dir, claude: { command } });
  return { dir, config, command };
}

test("Notion card activity keeps comments, actual transitions and independently readable same-day runs", async t => {
  const { command, config } = useBoardConfig(t);
  writeFileSync(process.env.COMMAND_CENTER_CONFIG, JSON.stringify(config));
  const page = {
    id: "abcd1234-aabb",
    parent: { data_source_id: config.board.notion.tasks },
    last_edited_time: new Date().toISOString(),
    properties: {
      Name: { title: [{ plain_text: "Test activity" }] },
      Agent: { select: { name: "Claude Code" } },
      Status: { status: { name: "This week" } },
    },
  };
  let rejectUpdate = false;
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith(`/pages/${page.id}`)) {
      if (init.method === "PATCH") {
        if (rejectUpdate) return new Response("Update rejected", { status: 500 });
        Object.assign(page.properties, JSON.parse(init.body).properties);
      }
      return Response.json(page);
    }
    return Response.json({ results: url.includes(config.board.notion.tasks) ? [page] : [], has_more: false });
  });

  assert.deepEqual(await getCardActivity(page.id), []);
  await assert.rejects(addCardComment(page.id, "  "), /Write a comment/);
  await addCardComment(page.id, "  First comment\nSecond line  ");
  await moveCard(page.id, "doing");
  await moveCard(page.id, "doing"); // Same status is not a change.
  rejectUpdate = true;
  await assert.rejects(moveCard(page.id, "done"), /Update rejected/);
  rejectUpdate = false;
  for (const text of ["First run", "Second run"]) {
    writeFileSync(command, `#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' '${text}'\n`, { mode: 0o700 });
    await startRun(page.id);
    for (let i = 0; i < 100 && isRunning(page.id); i++) await setTimeout(10);
    assert.equal(isRunning(page.id), false);
  }
  const entries = await getCardActivity(page.id);
  assert.deepEqual(entries.map(e => e.kind === "status" ? [e.from, e.to] : e.text), [
    "Second run", ["Running", "Needs review"], ["Needs review", "Running"],
    "First run", ["Running", "Needs review"], ["In progress", "Running"],
    ["This week", "In progress"], "First comment\nSecond line",
  ]);
  const [second, first] = entries.filter(e => e.kind === "result");
  assert.notEqual(first.file, second.file);
  assert.match(savedResult(page.id, first.file).text, /First run/);
  assert.match(savedResult(page.id, second.file).text, /Second run/);

  page.properties.Status.status.name = "Running"; // Notion still says Running after an interrupted run.
  await Promise.all([getBoard(), getBoard()]);
  const interrupted = (await getCardActivity(page.id)).slice(0, 2);
  assert.match(interrupted[0].text, /Run interrupted/);
  assert.deepEqual([interrupted[1].from, interrupted[1].to], ["Running", "Waiting"]);
});

test("application comments and status history stay with a card after sheet rows move", async t => {
  const { dir, config } = useBoardConfig(t);
  config.sheet = { spreadsheetId: "test-sheet" };
  config.board.apps = { tab: "Apps" };
  writeFileSync(process.env.COMMAND_CENTER_CONFIG, JSON.stringify(config));
  const token = join(dir, "token.json");
  writeFileSync(token, JSON.stringify({ client_id: "stub", refresh_token: "stub" }));
  const previous = process.env.GOOGLE_TOKEN_PATH;
  process.env.GOOGLE_TOKEN_PATH = token;
  t.after(() => {
    if (previous === undefined) delete process.env.GOOGLE_TOKEN_PATH;
    else process.env.GOOGLE_TOKEN_PATH = previous;
  });
  const header = ["Company", "Role", "Status", "Update"];
  const first = ["Example Inc.", "Engineer", "Recruiter Screen"];
  const second = ["Other Inc.", "Engineer", "Pending"];
  let rows = [first, second];
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "stub", expires_in: 3600 });
    if (url.endsWith("/values:batchUpdate")) {
      const [entry] = JSON.parse(init.body).data;
      assert.equal(entry.range, "'Apps'!C2");
      first[2] = entry.values[0][0];
      return Response.json({});
    }
    if (url.endsWith(encodeURIComponent("'Apps'!A1:K1"))) return Response.json({ values: [header] });
    assert.ok(url.endsWith(encodeURIComponent("'Apps'!A1:K2000")));
    return Response.json({ values: [header, ...rows] });
  });
  await addCardComment("app:2", "Ask about remote work");
  await moveCard("app:2", null, "HM Interview");
  rows = [second, first];
  assert.deepEqual(await getCardActivity("app:2"), []);
  const [status, comment] = await getCardActivity("app:3");
  assert.deepEqual([status.from, status.to, comment.text], ["Recruiter Screen", "HM Interview", "Ask about remote work"]);
});
