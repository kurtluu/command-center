import assert from "node:assert/strict";
import { test } from "node:test";
import { addCardComment, createCard, getBoard, setAgentState } from "../src/lib/board.ts";
import { diffBoardNotifications, mergeBoardNotifications, notificationActivity } from "../src/lib/board-notifications.ts";
import { COLUMNS } from "../src/lib/board-shared.ts";
import type { Board, Card } from "../src/lib/board-shared.ts";

const card: Card = { id: "card", title: "Review changes", source: "agent", status: "Waiting", column: "waiting", area: null, projectId: null, sort: 0 };
const since = Date.parse("2026-12-17T10:00:00Z");
const now = since + 60_000;
const eventTime = new Date(since + 1000).toISOString();
const snapshot = (cards: Card[], fetchedAt = since): Board => ({
  source: "sample", cards, fetchedAt, columns: COLUMNS,
  areas: [], projects: [], agentOptions: [], warnings: [], weekLabel: "", timezone: "UTC", velocity: [],
});

test("first load and source changes establish a baseline without replaying history", () => {
  const after = snapshot([{ ...card, notificationActivity: [{ id: "comment", at: eventTime, kind: "comment" }] }], now);
  assert.deepEqual(diffBoardNotifications(null, after), []);
  assert.deepEqual(diffBoardNotifications({ ...snapshot([card]), source: "notion" }, after), []);
  assert.deepEqual(diffBoardNotifications(after, after), []);
});

test("a run that starts and finishes between polls and each new comment generate notifications", () => {
  const activity = notificationActivity([
    { id: "new", at: eventTime, kind: "comment", text: "Private comment content" },
    { id: "finish", at: eventTime, kind: "status", from: "Running", to: "Needs review" },
    { id: "started", at: eventTime, kind: "status", from: "Waiting", to: "Running" },
    { id: "old", at: new Date(since - 1000).toISOString(), kind: "comment", text: "Before the previous board load" },
  ], card);
  assert.deepEqual(activity[0], { id: "new", at: eventTime, kind: "comment" });
  const incoming = diffBoardNotifications(snapshot([card]), snapshot([{ ...card, notificationActivity: activity }], now));
  assert.deepEqual(incoming.map(({ id, kind }) => [id, kind]), [["new", "comment"], ["finish", "agent-finished"]]);
  const read = incoming.map(notice => ({ ...notice, read: true }));
  assert.deepEqual(mergeBoardNotifications(read, incoming), mergeBoardNotifications([], read));
});

test("merging two tab snapshots preserves both tabs' new notices and read state in either order", () => {
  const shared = { id: "shared", cardId: card.id, title: card.title, kind: "comment", at: eventTime, read: false } as const;
  const left = { ...shared, id: "left", at: new Date(since + 2000).toISOString() };
  const right = { ...shared, id: "right", at: new Date(since + 3000).toISOString() };
  const read = { ...shared, read: true };
  assert.deepEqual(mergeBoardNotifications([left, shared], [right, read]), [right, left, read]);
  assert.deepEqual(mergeBoardNotifications([right, read], [left, shared]), [right, left, read]);
});

test("only a confirmed merge notifies, including when the merge poller links and moves the card in one poll", () => {
  const pullRequest = { url: "https://github.com/example/repo/pull/42", number: "42" };
  const open = snapshot([{ ...card, pullRequest: { ...pullRequest, state: "open" } }]);
  const done = { ...card, status: "Done", column: "done" } as const;
  assert.deepEqual(diffBoardNotifications(open, snapshot([{ ...done, pullRequest }], now)), []);
  assert.deepEqual(diffBoardNotifications(open, snapshot([{ ...done, pullRequest: { ...pullRequest, state: "closed" } }], now)), []);
  const merged = snapshot([{ ...done, pullRequest: { ...pullRequest, state: "merged" } }], now);
  assert.deepEqual(diffBoardNotifications(open, merged).map(notice => notice.kind), ["pr-merged"]);
  assert.deepEqual(diffBoardNotifications(snapshot([card]), merged).map(notice => notice.kind), ["pr-merged"]);
  assert.deepEqual(diffBoardNotifications(merged, merged), []);
});

test("board polling exposes comment and run completion metadata without their contents", async t => {
  const token = process.env.NOTION_TOKEN;
  delete process.env.NOTION_TOKEN;
  t.after(() => { if (token !== undefined) process.env.NOTION_TOKEN = token; });
  const id = await createCard({ title: "Notification test card", agent: "Aifred" });
  const previous = await getBoard({ includeNotificationActivity: true });
  await setAgentState(id, "Running");
  await setAgentState(id, "Waiting", "Result content");
  await addCardComment(id, "Comment content");
  const next = await getBoard({ includeNotificationActivity: true });
  const activity = next.cards.find(card => card.id === id)?.notificationActivity;
  assert.equal(activity?.length, 2);
  assert.ok(activity?.every(entry => Object.keys(entry).length === 3));
  assert.deepEqual(diffBoardNotifications(previous, next).map(entry => entry.kind).sort(), ["agent-finished", "comment"]);
  assert.equal((await getBoard()).cards.find(card => card.id === id)?.notificationActivity, undefined);
});
