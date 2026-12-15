import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recordTransition } from "../src/lib/board-activity.ts";
import { addCardComment, deleteCardComment, getBoard, getCardActivity, moveCard } from "../src/lib/board.ts";

function setEnv(t, key, value) {
  const previous = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

test("deleting a sample comment only removes the selected entry from its card", async t => {
  setEnv(t, "NOTION_TOKEN");
  setEnv(t, "COMMAND_CENTER_CONFIG", "config/command-center.example.json");
  const [first, other] = (await getBoard()).cards;
  const [comment] = await addCardComment(first.id, "Same text");
  const [keep] = await addCardComment(first.id, "Same text");
  await moveCard(first.id, "doing");
  const [status] = await getCardActivity(first.id);
  await assert.rejects(deleteCardComment(other.id, comment.id), /No comment found/);
  await assert.rejects(deleteCardComment(first.id, status.id), /No comment found/);
  assert.deepEqual(await deleteCardComment(first.id, comment.id), [status, keep]);
  assert.deepEqual(await getCardActivity(first.id), [status, keep]);
});

test("deleting a persisted comment rewrites the journal without changing status or results", async t => {
  const dir = mkdtempSync(join(tmpdir(), "delete-board-comment-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  setEnv(t, "NOTION_TOKEN", "stub");
  setEnv(t, "COMMAND_CENTER_CONFIG", "config/command-center.example.json");
  setEnv(t, "COMMAND_CENTER_ACTIVITY_DIR", dir);
  const id = "test-card";
  t.mock.method(globalThis, "fetch", url => {
    assert.equal(url, `https://api.notion.com/v1/pages/${id}`);
    return Response.json({ id, parent: { data_source_id: "YOUR_TASKS_DATA_SOURCE_ID" } });
  });

  const [comment] = await addCardComment(id, "Remove this note");
  recordTransition("testcard", false, "Running", "Needs review", { text: "Agent output" });
  const [result, status] = await getCardActivity(id);
  await assert.rejects(deleteCardComment(id, result.id), /No comment found/);
  await assert.rejects(deleteCardComment(id, status.id), /No comment found/);
  assert.deepEqual(await deleteCardComment(id, comment.id), [result, status]);
  assert.deepEqual(await getCardActivity(id), [result, status]);
  const [journal, ...others] = readdirSync(dir);
  assert.deepEqual(others, []);
  assert.deepEqual(readFileSync(join(dir, journal), "utf8").trim().split("\n").map(JSON.parse), [status, result]);
});
