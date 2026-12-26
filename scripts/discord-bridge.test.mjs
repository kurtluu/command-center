import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chunkDiscordMessage,
  createBridgeClient,
  extractDevinMessages,
  handleDiscordMessage,
  loadConfig,
  shouldHandleMessage,
  startDiscordGateway,
  stripBotMention,
} from "./discord-bridge-lib.mjs";

const credentials = { DISCORD_BOT_TOKEN: "discord-test", DEVIN_API_KEY: "devin-test" };
const dm = { id: "original", channel_id: "dm", author: { id: "u1", username: "kurt" }, content: "Hello" };
const guild = { ...dm, guild_id: "guild", channel_id: "allowed", content: "<@bot> Hello <@!bot>" };
const config = (env = {}) => loadConfig({ ...credentials, DISCORD_ALLOWED_USER_IDS: "u1", ...env });

test("reads bridge defaults and env overrides", () => {
  const defaults = config();
  assert.equal(defaults.sessionId, "devin-4fc1c9273a0b4bab91892bab347a9f83");
  assert.equal(defaults.orgId, "org-cdafab3507724d4bb29a581caa4ebfb2");
  assert.equal(defaults.devinBase, "https://api.devin.ai");
  assert.equal(defaults.pollIntervalMs, 2500);
  assert.equal(defaults.replyTimeoutMs, 120_000);
  assert.equal(defaults.replySettleMs, 10_000);
  assert.equal(config({ DEVIN_SESSION_ID: " devin-other " }).sessionId, "devin-other");
  assert.throws(() => loadConfig({}), /DISCORD_BOT_TOKEN and DEVIN_API_KEY/);
  assert.throws(() => config({ DEVIN_REPLY_TIMEOUT_MS: "0" }), /positive integer/);
  assert.throws(() => config({ DEVIN_REPLY_SETTLE_MS: "0" }), /positive integer/);
  assert.throws(() => config({ DISCORD_REQUIRE_MENTION: "maybe" }), /true or false/);
});

test("requires a user allowlist and fails closed for both DMs and guild messages", () => {
  assert.throws(() => loadConfig(credentials), /DISCORD_ALLOWED_USER_IDS/);
  assert.throws(() => config({ DISCORD_ALLOWED_USER_IDS: "" }), /DISCORD_ALLOWED_USER_IDS/);
  assert.throws(() => config({ DISCORD_ALLOWED_USER_IDS: " , " }), /DISCORD_ALLOWED_USER_IDS/);
  const rules = { ...config(), allowedUserIds: new Set() };
  assert.equal(shouldHandleMessage(dm, "bot", rules), false);
  assert.equal(shouldHandleMessage(guild, "bot", rules), false);
});

test("chunks on newline or space, preserves text, and keeps Unicode pairs intact", () => {
  assert.deepEqual(chunkDiscordMessage(""), []);
  assert.deepEqual(chunkDiscordMessage("short reply"), ["short reply"]);
  for (const boundary of ["\n", " "]) {
    const first = "a".repeat(1990) + boundary;
    assert.deepEqual(chunkDiscordMessage(first + "b".repeat(100)), [first, "b".repeat(100)]);
  }
  const text = "x".repeat(1999) + "🙂" + "x".repeat(2100);
  const chunks = chunkDiscordMessage(text);
  assert.ok(chunks.every((chunk) => chunk.length <= 2000));
  assert.equal(chunks[0].length, 1999);
  assert.equal(chunks.join(""), text);
});

test("filters bots, blank content, disallowed users and channels, and guild messages without a mention", () => {
  const rules = config({
    DISCORD_ALLOWED_CHANNEL_IDS: "allowed, another",
    DISCORD_ALLOWED_USER_IDS: "u1, u2",
  });
  assert.equal(shouldHandleMessage(dm, "bot", rules), true);
  assert.equal(shouldHandleMessage(guild, "bot", rules), true);
  assert.equal(shouldHandleMessage({ ...guild, content: "Hello <@!bot>" }, "bot", rules), true);
  assert.equal(shouldHandleMessage({ ...guild, content: "Discord reply", mentions: [{ id: "bot" }] }, "bot", rules), true);
  assert.equal(shouldHandleMessage({ ...guild, content: "Hello" }, "bot", rules), false);
  assert.equal(shouldHandleMessage({ ...guild, channel_id: "other" }, "bot", rules), false);
  assert.equal(shouldHandleMessage({ ...dm, author: { id: "other" } }, "bot", rules), false);
  assert.equal(shouldHandleMessage({ ...dm, author: { id: "u1", bot: true } }, "bot", rules), false);
  assert.equal(shouldHandleMessage({ ...dm, author: { id: "bot" } }, "bot", config()), false);
  assert.equal(shouldHandleMessage({ ...dm, content: " " }, "bot", rules), false);
  assert.equal(shouldHandleMessage({ ...guild, content: "<@bot> <@!bot>" }, "bot", rules), false);
  assert.equal(shouldHandleMessage({ ...guild, content: "Hello" }, "bot", config({ DISCORD_REQUIRE_MENTION: "false" })), true);
  assert.equal(stripBotMention(guild.content, "bot"), "Hello");
});

test("extracts new assistant messages across documented and alternate response shapes", () => {
  const items = [
    { event_id: "old", source: "devin", message: "already seen", created_at: 1780000000 },
    { event_id: "a", source: "devin", message: "one", created_at: 1780000000 },
    { event_id: "a", source: "devin", message: "duplicate", created_at: 1780000000 },
    { id: "b", type: "devin_message", content: "two" },
    { id: "c", role: "assistant", text: "three" },
    { id: "d", origin: "devin", message: "four" },
    { id: "user", source: "user", origin: "devin", message: "do not relay" },
    { id: "earlier", source: "devin", message: "too old", created_at: 1779999999 },
    { id: "empty", source: "devin", message: " " },
    null,
  ];
  for (const payload of [items, { items }, { data: { items } }, { data: { messages: items } }]) {
    assert.deepEqual(
      extractDevinMessages(payload, new Set(["old"]), 1780000000000).map((reply) => reply.content),
      ["one", "two", "three", "four"],
    );
  }
  assert.deepEqual(extractDevinMessages({ data: { items: null } }), []);
});

test("relays a guild message, polling Devin after a paginated baseline and replying on Discord", async () => {
  const settings = config({ DEVIN_POLL_INTERVAL_MS: "1", DEVIN_REPLY_SETTLE_MS: "20" });
  const devinUrl = `https://api.devin.ai/v3/organizations/${settings.orgId}/sessions/${settings.sessionId}/messages`;
  const discordUrl = "https://discord.com/api/v10/channels/allowed";
  const old = { event_id: "old", source: "devin", message: "Previous reply", created_at: 1780000000 };
  const sent = { event_id: "user", source: "user", message: "Echo", created_at: 1780000001 };
  const reply = { event_id: "reply", source: "devin", message: "Linus replies", created_at: 1780000002 };
  const calls = [];
  let cursorReads = 0;
  const client = createBridgeClient(settings, {
    fetchImpl: async (url, { method, headers, body, redirect }) => {
      url = String(url);
      assert.equal(redirect, "error");
      assert.equal(headers.authorization, url.startsWith(devinUrl) ? "Bearer devin-test" : "Bot discord-test");
      calls.push([method, url, body && JSON.parse(body)]);
      if (url === discordUrl) return Response.json({ name: "linus" });
      if (url === `${discordUrl}/typing`) return new Response(null, { status: 204 });
      if (url === `${discordUrl}/messages`) return Response.json({ id: "posted" });
      if (method === "POST" && url === devinUrl) return Response.json({});
      if (method === "GET" && url === devinUrl) {
        return Response.json({ items: [old], has_next_page: true, end_cursor: "previous page" });
      }
      if (method === "GET" && url === `${devinUrl}?after=previous+page`) {
        const items = [[], [sent]][cursorReads++] ?? [sent, reply];
        return Response.json({ items });
      }
      assert.fail(`Unexpected ${method} ${url}`);
    },
  });

  assert.equal(await handleDiscordMessage(guild, "bot", settings, client, new AbortController().signal), true);
  assert.deepEqual(calls.slice(0, 8), [
    ["GET", discordUrl, undefined],
    ["POST", `${discordUrl}/typing`, undefined],
    ["GET", devinUrl, undefined],
    ["GET", `${devinUrl}?after=previous+page`, undefined],
    ["POST", devinUrl, { message: "[Discord #linus | @kurt]: Hello" }],
    ["GET", `${devinUrl}?after=previous+page`, undefined],
    ["GET", `${devinUrl}?after=previous+page`, undefined],
    ["POST", `${discordUrl}/messages`, {
      content: "Linus replies",
      allowed_mentions: { parse: [], replied_user: false },
      message_reference: { message_id: "original", fail_if_not_exists: false },
    }],
  ]);
  for (const call of calls.slice(8)) {
    assert.deepEqual(call, ["GET", `${devinUrl}?after=previous+page`, undefined]);
  }
});

test("relays progress and final Devin replies immediately without reposting either", async () => {
  const settings = config({ DEVIN_POLL_INTERVAL_MS: "1", DEVIN_REPLY_SETTLE_MS: "30" });
  const progress = { event_id: "progress", source: "devin", message: "Working on it." };
  const final = { event_id: "final", source: "devin", message: "Ready." };
  const posted = [];
  let reads = 0;
  const client = createBridgeClient(settings, {
    fetchImpl: async (url, { method, body }) => {
      if (method === "GET") {
        reads++;
        if (reads === 1) return Response.json({ items: [] });
        if (reads === 2) return Response.json({ items: [progress] });
        assert.equal(posted[0], progress.message);
        return Response.json({ items: [progress, final] });
      }
      if (String(url).startsWith("https://discord.com") && body) {
        posted.push(JSON.parse(body).content);
      }
      return new Response(null, { status: 204 });
    },
  });
  assert.equal(await handleDiscordMessage(dm, "bot", settings, client, new AbortController().signal), true);
  assert.deepEqual(posted, [progress.message, final.message]);
});

test("ignores filtered messages and posts a DM timeout without a guild reference", async () => {
  const settings = config({ DEVIN_POLL_INTERVAL_MS: "1", DEVIN_REPLY_TIMEOUT_MS: "15" });
  const posts = [];
  const client = createBridgeClient(settings, {
    fetchImpl: async (url, { method, body }) => {
      if (method === "GET") return Response.json({ items: [] });
      if (!body) return new Response(null, { status: 204 });
      posts.push([String(url), JSON.parse(body)]);
      return Response.json({});
    },
  });
  const { signal } = new AbortController();
  assert.equal(await handleDiscordMessage({ ...dm, content: "" }, "bot", settings, client, signal), false);
  assert.deepEqual(posts, []);
  assert.equal(await handleDiscordMessage(dm, "bot", settings, client, signal), false);
  assert.equal(posts[0][1].message, "[Discord DM | @kurt]: Hello");
  assert.deepEqual(posts[1], ["https://discord.com/api/v10/channels/dm/messages", {
    content: "Linus did not reply before the bridge timed out.",
    allowed_mentions: { parse: [], replied_user: false },
  }]);
});

test("does not send Devin a message when the baseline request fails", async () => {
  const settings = config();
  const calls = [];
  const client = createBridgeClient(settings, {
    fetchImpl: async (url, { method }) => {
      calls.push(method);
      return new Response(null, { status: String(url).endsWith("/typing") ? 204 : 403 });
    },
  });
  await assert.rejects(
    handleDiscordMessage(dm, "bot", settings, client, new AbortController().signal),
    /Devin GET request failed \(HTTP 403\)/,
  );
  assert.deepEqual(calls, ["POST", "GET"]);
});

test("Gateway identifies, heartbeats, reconnects and resumes with the last sequence", async () => {
  const sockets = [];
  let createSecondSocket;
  const secondSocket = new Promise((resolve) => { createSecondSocket = resolve; });
  class FakeSocket extends EventTarget {
    readyState = 1;
    frames = [];

    constructor(url) {
      super();
      this.url = String(url);
      sockets.push(this);
      if (sockets.length === 2) createSecondSocket(this);
    }

    receive(packet) {
      this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(packet) }));
    }

    send(frame) {
      this.frames.push(JSON.parse(frame));
    }

    close() {
      this.dispatchEvent(new Event("close"));
    }
  }
  const messages = [];
  const stop = startDiscordGateway({
    token: "test-token",
    onMessage: (...args) => messages.push(args),
    onFatal: assert.fail,
    WebSocketImpl: FakeSocket,
  });
  try {
    const [first] = sockets;
    assert.equal(first.url, "wss://gateway.discord.gg/?v=10&encoding=json");
    const hello = { op: 10, d: { heartbeat_interval: 60_000 } };
    first.receive(hello);
    assert.equal(first.frames[0].op, 2);
    assert.equal(first.frames[0].d.intents, 37377);
    first.receive({ op: 0, s: 8, t: "READY", d: { session_id: "discord-session", resume_gateway_url: "wss://resume.discord.gg", user: { id: "bot" } } });
    first.receive({ op: 0, s: 9, t: "MESSAGE_CREATE", d: dm });
    first.receive({ op: 1 });
    first.receive({ op: 11 });
    assert.deepEqual(first.frames[1], { op: 1, d: 9 });
    assert.deepEqual(messages, [[dm, "bot"]]);
    first.receive({ op: 7 });
    const second = await secondSocket;
    assert.equal(second.url, "wss://resume.discord.gg/?v=10&encoding=json");
    second.receive(hello);
    assert.deepEqual(second.frames[0], { op: 6, d: { token: "test-token", session_id: "discord-session", seq: 9 } });
  } finally {
    stop();
  }
});

test("Gateway reconnects after a missed ACK without a close event and ignores stale events", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sockets = [];
  class DeadSocket extends EventTarget {
    readyState = 1;
    frames = [];
    closeCodes = [];

    constructor() {
      super();
      sockets.push(this);
    }

    receive(packet) {
      this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(packet) }));
    }

    send(frame) {
      this.frames.push(JSON.parse(frame));
    }

    close(code) {
      this.closeCodes.push(code);
    }
  }
  const stop = startDiscordGateway({
    token: "test-token",
    onMessage: assert.fail,
    onFatal: assert.fail,
    WebSocketImpl: DeadSocket,
  });
  try {
    const [first] = sockets;
    const hello = { op: 10, d: { heartbeat_interval: 20 } };
    first.receive(hello);
    first.receive({ op: 0, s: 8, t: "READY", d: { session_id: "discord-session", user: { id: "bot" } } });
    t.mock.timers.tick(20);
    assert.deepEqual(first.frames[1], { op: 1, d: 8 });
    t.mock.timers.tick(20);
    assert.deepEqual(first.closeCodes, [4000]);
    t.mock.timers.tick(1000);
    assert.equal(sockets.length, 2);

    const [, second] = sockets;
    second.receive(hello);
    first.receive({ op: 0, s: 99, t: "MESSAGE_CREATE", d: dm });
    first.dispatchEvent(new Event("error"));
    first.dispatchEvent(new CloseEvent("close", { code: 4004 }));
    t.mock.timers.tick(20);
    assert.deepEqual(second.frames, [
      { op: 6, d: { token: "test-token", session_id: "discord-session", seq: 8 } },
      { op: 1, d: 8 },
    ]);
    assert.equal(sockets.length, 2);
  } finally {
    stop();
  }
});
