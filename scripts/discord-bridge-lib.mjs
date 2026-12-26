import { setTimeout as delay } from "node:timers/promises";

const DISCORD_API = "https://discord.com/api/v10";
const DISCORD_GATEWAY = "wss://gateway.discord.gg";
const DISCORD_INTENTS = (1 << 0) | (1 << 9) | (1 << 12) | (1 << 15);
const FATAL_CLOSE_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);

function milliseconds(env, key, fallback) {
  const value = Number(env[key]?.trim() || fallback);
  if (!Number.isInteger(value) || value < 1 || value > 2_147_483_647) {
    throw new Error(`${key} must be a positive integer in milliseconds.`);
  }
  return value;
}

export function loadConfig(env) {
  const discordToken = env.DISCORD_BOT_TOKEN?.trim();
  const devinKey = env.DEVIN_API_KEY?.trim();
  if (!discordToken || !devinKey) {
    throw new Error("Set DISCORD_BOT_TOKEN and DEVIN_API_KEY in .env.local.");
  }
  const ids = (key) => new Set((env[key] ?? "").split(",").map((id) => id.trim()).filter(Boolean));
  const allowedUserIds = ids("DISCORD_ALLOWED_USER_IDS");
  if (!allowedUserIds.size) {
    throw new Error("Set DISCORD_ALLOWED_USER_IDS to at least one trusted Discord user ID.");
  }
  const mention = env.DISCORD_REQUIRE_MENTION?.trim().toLowerCase() || "true";
  if (mention !== "true" && mention !== "false") {
    throw new Error("DISCORD_REQUIRE_MENTION must be true or false.");
  }
  return {
    discordToken,
    devinKey,
    orgId: env.DEVIN_ORG_ID?.trim() || "org-cdafab3507724d4bb29a581caa4ebfb2",
    sessionId: env.DEVIN_SESSION_ID?.trim() || "devin-4fc1c9273a0b4bab91892bab347a9f83",
    devinBase: (env.DEVIN_API_BASE?.trim() || "https://api.devin.ai").replace(/\/+$/, ""),
    allowedChannelIds: ids("DISCORD_ALLOWED_CHANNEL_IDS"),
    allowedUserIds,
    requireMention: mention === "true",
    pollIntervalMs: milliseconds(env, "DEVIN_POLL_INTERVAL_MS", 2500),
    replyTimeoutMs: milliseconds(env, "DEVIN_REPLY_TIMEOUT_MS", 120_000),
    replySettleMs: milliseconds(env, "DEVIN_REPLY_SETTLE_MS", 10_000),
  };
}

export function shouldHandleMessage(message, botId, config) {
  const author = message?.author;
  if (!author?.id || author.bot || author.id === botId || message.webhook_id || author.system ||
      !message.channel_id || typeof message.content !== "string") return false;
  if (!config.allowedUserIds.has(author.id)) return false;
  if (message.guild_id) {
    if (config.allowedChannelIds.size && !config.allowedChannelIds.has(message.channel_id)) return false;
    if (config.requireMention && !message.mentions?.some((user) => user.id === botId) &&
        !message.content.includes(`<@${botId}>`) && !message.content.includes(`<@!${botId}>`)) return false;
  }
  return !!stripBotMention(message.content, botId);
}

export function stripBotMention(content, botId) {
  return content.replaceAll(`<@${botId}>`, "").replaceAll(`<@!${botId}>`, "").trim();
}

export function chunkDiscordMessage(content) {
  const chunks = [];
  const limit = 2000;
  while (content.length > limit) {
    let end = content.lastIndexOf("\n", limit - 1) + 1 || content.lastIndexOf(" ", limit - 1) + 1 || limit;
    if (/^[\uDC00-\uDFFF]$/.test(content[end])) end--;
    chunks.push(content.slice(0, end));
    content = content.slice(end);
  }
  if (content.length) chunks.push(content);
  return chunks;
}

function timestamp(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  if (typeof value !== "string" || !value.trim()) return undefined;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return timestamp(numeric);
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function readPage(response) {
  const data = response?.data ?? response;
  const items = Array.isArray(data) ? data : data?.items ?? data?.messages;
  return {
    items: Array.isArray(items) ? items : null,
    cursor: data?.has_next_page ? data.end_cursor : null,
  };
}

function normalizeMessage(item) {
  const content = item.message ?? item.content ?? item.text;
  const time = timestamp(item.created_at ?? item.timestamp);
  const id = item.event_id ?? item.id ?? item.message_id;
  const key = id == null
    ? JSON.stringify([time, item.source ?? item.type ?? item.role ?? item.origin, content])
    : String(id);
  return { item, content, time, key };
}

export function extractDevinMessages(response, seen = new Set(), oldestTime = -Infinity) {
  const unique = new Set(seen);
  const replies = [];
  for (const raw of readPage(response).items ?? []) {
    if (!raw || typeof raw !== "object") continue;
    const entry = normalizeMessage(raw);
    const { item, content, time, key } = entry;
    if (typeof content !== "string" || !content.trim() || unique.has(key) ||
        (time !== undefined && time < oldestTime) ||
        [item.source, item.type, item.role, item.origin].some((value) => value === "user" || value === "user_message") ||
        !(item.source === "devin" || item.type === "devin_message" || item.role === "assistant" || item.origin === "devin")) continue;
    unique.add(key);
    replies.push({ content, time, key });
  }
  return replies;
}

export function createBridgeClient(config, { fetchImpl = fetch } = {}) {
  const devinMessages = `${config.devinBase}/v3/organizations/${encodeURIComponent(config.orgId)}/sessions/${encodeURIComponent(config.sessionId)}/messages`;
  const discordChannel = (id) => `${DISCORD_API}/channels/${encodeURIComponent(id)}`;

  async function request(service, url, authorization, signal, method = "GET", body) {
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: { authorization, ...(body && { "content-type": "application/json" }) },
        ...(body && { body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      throw new Error(`${service} ${method} request failed.`, { cause: error });
    }
    if (!response.ok) throw new Error(`${service} ${method} request failed (HTTP ${response.status}).`);
    return response;
  }

  const devin = (url, signal, method, body) => request("Devin", url, `Bearer ${config.devinKey}`, signal, method, body);
  const discord = (url, signal, method, body) => request("Discord", url, `Bot ${config.discordToken}`, signal, method, body);
  const channelNames = new Map();

  return {
    async listMessages(signal, after = null) {
      const items = [];
      const cursors = new Set();
      let lastPageStart;
      do {
        lastPageStart = after;
        const url = new URL(devinMessages);
        if (after) url.searchParams.set("after", after);
        const response = await devin(url, signal);
        const page = readPage(await response.json());
        if (!page.items) throw new Error("Devin messages response has no message list.");
        for (const item of page.items) items.push(item);
        after = page.cursor;
        if (after && (after === lastPageStart || cursors.has(after))) {
          throw new Error("Devin messages returned a repeated cursor.");
        }
        cursors.add(after);
      } while (after);
      return { items, lastPageStart };
    },
    async sendMessage(message, signal) {
      const response = await devin(devinMessages, signal, "POST", { message });
      await response.body?.cancel();
    },
    async channelName(id, signal) {
      if (!channelNames.has(id)) {
        const response = await discord(discordChannel(id), signal);
        const channel = await response.json();
        channelNames.set(id, channel.name || id);
      }
      return channelNames.get(id);
    },
    async typing(id, signal) {
      await discord(`${discordChannel(id)}/typing`, signal, "POST");
    },
    async reply(message, content, signal) {
      let first = true;
      for (const chunk of chunkDiscordMessage(content)) {
        const response = await discord(`${discordChannel(message.channel_id)}/messages`, signal, "POST", {
          content: chunk,
          allowed_mentions: { parse: [], replied_user: false },
          ...(first && message.guild_id && {
            message_reference: { message_id: message.id, fail_if_not_exists: false },
          }),
        });
        await response.body?.cancel();
        first = false;
      }
    },
  };
}

export async function handleDiscordMessage(message, botId, config, client, signal) {
  if (!shouldHandleMessage(message, botId, config)) return false;

  let channel = "DM";
  if (message.guild_id) {
    const name = await client.channelName(message.channel_id, signal).catch(() => message.channel_id);
    channel = `#${name}`;
  }
  const sender = message.author.username || message.author.id;
  const input = `[Discord ${channel} | @${sender}]: ${stripBotMention(message.content, botId)}`;
  const typingAbort = new AbortController();
  const typingSignal = AbortSignal.any([signal, typingAbort.signal]);
  const typing = () => { void client.typing(message.channel_id, typingSignal).catch(() => {}); };
  typing();
  const typingTimer = setInterval(typing, 8000);

  try {
    const baseline = await client.listMessages(signal);
    const seenIds = new Set();
    let oldestTime = -Infinity;
    for (const raw of baseline.items) {
      if (!raw || typeof raw !== "object") continue;
      const entry = normalizeMessage(raw);
      seenIds.add(entry.key);
      oldestTime = Math.max(oldestTime, entry.time ?? -Infinity);
    }
    await client.sendMessage(input, signal);
    const timeout = AbortSignal.timeout(config.replyTimeoutMs);
    const polling = AbortSignal.any([signal, timeout]);
    let after = baseline.lastPageStart;
    let settle;
    let pollSignal = polling;
    while (true) {
      let page;
      try {
        await delay(config.pollIntervalMs, undefined, { signal: pollSignal });
        page = await client.listMessages(pollSignal, after);
      } catch (error) {
        if (signal.aborted || (!timeout.aborted && !settle?.aborted)) throw error;
        break;
      }
      after = page.lastPageStart;
      const replies = extractDevinMessages(page, seenIds, oldestTime);
      if (!replies.length) continue;
      settle = AbortSignal.timeout(config.replySettleMs);
      pollSignal = AbortSignal.any([polling, settle]);
      for (const reply of replies) {
        await client.reply(message, reply.content, signal);
        seenIds.add(reply.key);
      }
    }
    if (!settle) {
      await client.reply(message, "Linus did not reply before the bridge timed out.", signal);
      return false;
    }
    return true;
  } finally {
    clearInterval(typingTimer);
    typingAbort.abort();
  }
}

export function startDiscordGateway({ token, onMessage, onFatal, WebSocketImpl = WebSocket }) {
  let socket;
  let stopped = false;
  let reconnectTimer;
  let heartbeatTimer;
  let sequence = null;
  let sessionId;
  let resumeUrl;
  let botId;
  let attempts = 0;

  function clearSession() {
    sequence = null;
    sessionId = resumeUrl = botId = undefined;
  }

  function closeSocket(ws, code) {
    try {
      ws?.close(code);
    } catch {
      // A failed close must not prevent the next connection.
    }
  }

  function scheduleReconnect(wait) {
    reconnectTimer = setTimeout(connect, wait ?? Math.min(1000 * 2 ** attempts++, 30_000));
  }

  function connect() {
    const url = new URL(resumeUrl || DISCORD_GATEWAY);
    url.search = "v=10&encoding=json";
    const current = socket = new WebSocketImpl(url);
    let acknowledged = true;

    const send = (op, d) => {
      if (current.readyState === 1) current.send(JSON.stringify({ op, d }));
    };
    const heartbeat = () => {
      acknowledged = false;
      send(1, sequence);
    };
    const reconnect = (wait) => {
      if (socket !== current) return;
      socket = null;
      clearTimeout(heartbeatTimer);
      closeSocket(current, 4000);
      scheduleReconnect(wait);
    };

    current.addEventListener("message", ({ data }) => {
      if (stopped || socket !== current) return;
      let packet;
      try {
        packet = JSON.parse(data);
      } catch {
        return;
      }
      if (packet.s != null) sequence = packet.s;
      switch (packet.op) {
        case 10: {
          const interval = packet.d.heartbeat_interval;
          function tick() {
            if (socket !== current) return;
            if (!acknowledged) {
              reconnect();
              return;
            }
            heartbeat();
            heartbeatTimer = setTimeout(tick, interval);
          }
          clearTimeout(heartbeatTimer);
          heartbeatTimer = setTimeout(tick, interval * Math.random());
          if (sessionId && sequence != null) {
            send(6, { token, session_id: sessionId, seq: sequence });
          } else {
            send(2, { token, intents: DISCORD_INTENTS, properties: { os: process.platform, browser: "linus-discord-bridge", device: "linus-discord-bridge" } });
          }
          break;
        }
        case 1:
          heartbeat();
          break;
        case 11:
          acknowledged = true;
          break;
        case 7:
          reconnect(0);
          break;
        case 9:
          if (!packet.d) clearSession();
          reconnect(1000 + Math.random() * 4000);
          break;
        case 0:
          if (packet.t === "READY") {
            sessionId = packet.d.session_id;
            resumeUrl = packet.d.resume_gateway_url;
            botId = packet.d.user.id;
            attempts = 0;
          } else if (packet.t === "RESUMED") {
            attempts = 0;
          } else if (packet.t === "MESSAGE_CREATE" && botId) {
            onMessage(packet.d, botId);
          }
          break;
      }
    });

    current.addEventListener("close", ({ code }) => {
      if (socket !== current) return;
      socket = null;
      clearTimeout(heartbeatTimer);
      if (stopped) return;
      if (FATAL_CLOSE_CODES.has(code)) {
        onFatal(new Error(`Discord Gateway closed with code ${code}.`));
        return;
      }
      if (code === 4007 || code === 4009) clearSession();
      scheduleReconnect();
    });
    current.addEventListener("error", () => reconnect());
  }

  connect();
  return () => {
    stopped = true;
    clearTimeout(reconnectTimer);
    clearTimeout(heartbeatTimer);
    const current = socket;
    socket = null;
    closeSocket(current, 1000);
  };
}
