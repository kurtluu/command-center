import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { beginAutoRun, disarmPreviousRunPull, getAgentCard, listWeekAutoCards, setAgentState, type AutoRunSelection } from "./board.ts";
import { clearAutoFollowUp, readAutoFollowUp, saveAutoFollowUp } from "./board-activity.ts";
import { COMMENT_LIMIT, isLinusWebhookAgent, type AgentName, type Card, type RoutableAgentName } from "./board-shared.ts";
import { loadConfig } from "./config.ts";
import { AUTO_DISPATCH_CONFIRMATION, LINUS_DISPATCH_CONFIRMATION, newEmmyPrMarker } from "./emmy-pr.ts";
import { hasNotion } from "./notion.ts";
import { running } from "./run-state.ts";

// Runs an agent card when you press Run. Local agents save a Markdown result and move to Needs review;
// Linus runs externally and moves to Waiting after webhook delivery. Failures move to Waiting with an error.
// Runs are not queued or persisted: a server restart mid-run kills the run,
// and the board then shows the card as interrupted (see run-state.ts) so it can be run again.

const expand = (p: string) => (p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);
export { isRunning } from "./run-state.ts";

function prompt(card: Card): string {
  return [
    `You're running as an agent card from the user's Command Center board.`,
    ``,
    `Task: ${card.title}${card.subtitle ? ` (${card.subtitle})` : ""}`,
    card.request ? `\n${card.request}` : "",
    ``,
    `Rules: never send, post, apply or publish anything outward-facing (emails, messages, LinkedIn, applications). Write a draft instead and say where it is. Don't push to git.`,
    `End with a short summary: what you did, what the user should review, and where any files you wrote are.`,
  ].join("\n");
}

export function configuredRoutableAgents(): RoutableAgentName[] {
  const cfg = loadConfig().board?.agents;
  const available: RoutableAgentName[] = [];
  if (cfg?.claude) available.push("Claude Code");
  if (cfg?.antigravity) available.push("Antigravity");
  if (cfg?.hermes) available.push("Aifred");
  available.push("Linus");
  return available;
}

export function assertAgentConfigured(agent: AgentName): void {
  if (isLinusWebhookAgent(agent)) return;
  const cfg = loadConfig().board?.agents;
  if (!cfg) throw new Error("No board.agents section in config/command-center.json");
  if (agent === "Claude Code" && !cfg.claude) throw new Error("Claude Code isn't configured");
  if (agent === "Antigravity" && !cfg.antigravity) throw new Error("Antigravity isn't configured");
  if (agent === "Aifred" && !cfg.hermes) throw new Error("Aifred isn't configured");
}

export async function startRun(id: string, followUp?: unknown): Promise<void> {
  if (followUp !== undefined && (typeof followUp !== "string" || !followUp.trim() || followUp.trim().length > COMMENT_LIMIT)) {
    throw new Error(`Follow-up notes must be between 1 and ${COMMENT_LIMIT} characters`);
  }
  await startCardRun(id, typeof followUp === "string" ? followUp.trim() : undefined);
}

export async function startRoutedRun(id: string): Promise<void> {
  await startCardRun(id, undefined, true);
}

async function startCardRun(id: string, followUp?: string, routed = false): Promise<void> {
  if (running.has(id)) throw new Error("This card is already running");
  const card = await getAgentCard(id);
  assertAgentConfigured(card.agent!);
  if (running.has(id)) throw new Error("This card is already running");
  const real = hasNotion();
  const routedRequest = routed && real ? readAutoFollowUp(id) : undefined;
  if (followUp !== undefined || routedRequest !== undefined) {
    if (card.column !== "waiting") throw new Error("Follow-ups are only available for cards in Waiting / Needs review");
    card.request = routedRequest ?? [
      card.request,
      card.result && `Previous run result:\n${card.result}`,
      `Follow-up from the user:\n${followUp}`,
    ].filter(Boolean).join("\n\n");
  }
  running.set(id, Date.now());
  const realFollowUp = real && (followUp !== undefined || routedRequest !== undefined);
  const awaitDelivery = realFollowUp && isLinusWebhookAgent(card.agent);
  try {
    if (realFollowUp) await disarmPreviousRunPull(id);
    if (!awaitDelivery) await setAgentState(id, "Running", "");
    if (routedRequest !== undefined && !awaitDelivery) clearAutoFollowUp(id);
  } catch (e) {
    running.delete(id);
    throw e;
  }
  const run = runCard(card, awaitDelivery);
  if (awaitDelivery) {
    await run;
    if (routedRequest !== undefined) clearAutoFollowUp(id);
  }
}

async function runCard(card: Card, reportDeliveryFailure = false) {
  const { id } = card;
  const started = Date.now();
  try {
    if (isLinusWebhookAgent(card.agent)) {
      if (!hasNotion()) {
        const sampleMessage = card.agent === "Auto"
          ? "Sample run only — connect Notion to send Auto cards to Linus for routing."
          : "Sample run only — connect Notion to send cards to Linus.";
        await setAgentState(id, "Waiting", sampleMessage);
        return;
      }
      const summary = await runLinus(card, reportDeliveryFailure);
      try {
        await setAgentState(id, "Waiting", summary);
      } catch {
        console.error("Linus accepted the card, but Command Center couldn't save the dispatch confirmation.");
      }
      return;
    }
    // Sample board (no Notion token): pretend, so the page can be tried without running a real agent.
    const text = !hasNotion() ? await fakeRun(card)
      : card.agent === "Aifred" ? await runHermes(prompt(card))
      : card.agent === "Antigravity" ? await runAntigravity(prompt(card))
      : await runClaude(prompt(card));
    const file = hasNotion() ? saveResult(card, text, started) : undefined;
    const summary = text.trim().slice(-1500) || "Agent completed without output."; // the summary is asked for last
    await setAgentState(id, "Needs review", `${summary}\n\nFull result: ${file ?? "(sample run, not saved)"}`, { text: summary, file });
  } catch (e) {
    const text = `Run failed: ${(e as Error).message}`;
    if (reportDeliveryFailure) {
      await setAgentState(id, "Waiting", undefined, { text }).catch(() => {});
      throw e;
    }
    let file: string | undefined;
    if (hasNotion() && !isLinusWebhookAgent(card.agent)) {
      try { file = saveResult(card, text, started); } catch { /* Keep the failure in card history regardless. */ }
    }
    await setAgentState(id, "Waiting", text, { text, file }).catch(() => {});
  } finally {
    running.delete(id);
  }
}

function linusWebhookConfig() {
  const configuredUrl = process.env.EMMY_WEBHOOK_URL?.trim();
  const secret = process.env.EMMY_WEBHOOK_SECRET?.trim();
  if (!configuredUrl || !secret) throw new Error("Linus isn't configured: set EMMY_WEBHOOK_URL and EMMY_WEBHOOK_SECRET in .env.local.");
  const url = URL.canParse(configuredUrl) ? new URL(configuredUrl) : null;
  if (!url || (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1"))) {
    throw new Error("Set EMMY_WEBHOOK_URL to a valid HTTPS URL.");
  }
  return { url, secret };
}

async function runLinus(card: Card, followUp: boolean): Promise<string> {
  const { url, secret } = linusWebhookConfig();
  const auto = card.agent === "Auto";
  const marker = newEmmyPrMarker(card.id);
  const availableAgents = auto ? configuredRoutableAgents() : null;
  const routingInstruction = availableAgents
    ? `This card is assigned to Auto: pick the best agent (${availableAgents.join(", ")}). To route it to a local agent on the Mac mini, call POST /api/board/dispatch with card_id and your chosen agent; if you handle it yourself, set agent to Linus.`
    : null;
  const request = [routingInstruction, card.request, `If you open a GitHub pull request for this run, include this exact line in its PR body:\n\n${marker}`]
    .filter(Boolean).join("\n\n");
  const pending = auto && followUp && card.request;
  if (pending) saveAutoFollowUp(card.id, pending);
  else if (auto) clearAutoFollowUp(card.id);
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Webhook-Secret": secret },
      body: JSON.stringify({
        card_id: card.id,
        title: card.title,
        subtitle: card.subtitle ?? null,
        request,
        pull_request_marker: marker,
        agent: "Emmy", // Preserve the value sent to existing webhook automations.
        ...(availableAgents ? { routing: "auto", requested_agent: "Auto", available_agents: availableAgents } : {}),
        metadata: {
          notion_url: card.url ?? null,
          area: card.area,
          project_id: card.projectId,
        },
        sent_at: new Date().toISOString(),
      }),
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("Couldn't reach the Linus webhook. Check EMMY_WEBHOOK_URL and the server's network connection.");
  }
  void res.body?.cancel().catch(() => {});
  if (!res.ok) {
    if (pending && res.status < 500) clearAutoFollowUp(card.id);
    throw new Error(`Linus webhook returned HTTP ${res.status}. Check the webhook settings in Devin.`);
  }
  return `${auto ? AUTO_DISPATCH_CONFIRMATION : LINUS_DISPATCH_CONFIRMATION}\n${marker}`;
}

const g = globalThis as typeof globalThis & { __ccAutoRunLoop?: boolean };

export function boardOrchestrator(env = process.env): "aifred" | "linus" | "off" {
  if (env.BOARD_AUTO_RUN === "off") return "off";
  const mode = env.BOARD_ORCHESTRATOR?.trim() || "aifred";
  return mode === "linus" || mode === "aifred" ? mode : "off";
}

export function heartbeatAgents(): RoutableAgentName[] {
  const agents = configuredRoutableAgents().filter(agent => agent !== "Linus");
  try { linusWebhookConfig(); return [...agents, "Linus"]; }
  catch { return agents; }
}

export async function startAutoCard(id: string, selection?: AutoRunSelection): Promise<boolean> {
  if (running.has(id)) return false;
  running.set(id, Date.now());
  let card: Card | undefined;
  try {
    card = await beginAutoRun(id, selection);
  } finally {
    if (!card) running.delete(id);
  }
  if (!card) return false;
  void runCard(card);
  return true;
}

export async function runReadyAutoCards() {
  if (!hasNotion() || !process.env.EMMY_WEBHOOK_URL?.trim() || !process.env.EMMY_WEBHOOK_SECRET?.trim()) return;
  linusWebhookConfig();
  for (const { id } of await listWeekAutoCards()) {
    try {
      await startAutoCard(id);
    } catch (err) {
      console.error(`[auto-run] Could not start ${id}:`, err);
    }
  }
}

export function startAutoRunLoop() {
  if (boardOrchestrator() !== "linus" || g.__ccAutoRunLoop) return;
  g.__ccAutoRunLoop = true;
  const tick = async () => {
    try { await runReadyAutoCards(); }
    catch (err) { console.error("[auto-run] Check failed:", err); }
    setTimeout(tick, 30 * 60_000).unref();
  };
  void tick();
}

const fakeRun = (card: Card) =>
  new Promise<string>(r => setTimeout(() => r(`Sample run of "${card.title}" by ${card.agent}.\n\nSummary: nothing was actually run. Connect Notion to run real agents.`), 4000));

/** Quotes a value for a POSIX shell command line (used only for the remote command in SSH mode). */
const sh = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;

/** Claude Code headless in the vault. Also used by the click-to-run skill buttons (skill-runs.ts). */
export function runClaude(text: string, opts: { extraArgs?: string[]; timeoutMin?: number } = {}): Promise<string> {
  const cfg = loadConfig().board!.agents!;
  const c = { ...cfg.claude!, timeoutMin: opts.timeoutMin ?? cfg.claude!.timeoutMin };
  const args = ["-p", "--output-format", "text", ...(c.args ?? []), ...(opts.extraArgs ?? [])];
  const path = `${join(homedir(), ".local/bin")}:/opt/homebrew/bin:${process.env.PATH ?? ""}`;
  // The request always goes in on stdin, never on a command line, so it is never interpreted by a shell.
  const child = c.ssh
    ? spawn("ssh", [
        "-i", expand(c.ssh.identity), "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "ServerAliveInterval=30",
        c.ssh.host,
        `cd ${sh(expand(cfg.vaultDir))} && PATH=${sh(path)} exec ${[expand(c.command), ...args].map(sh).join(" ")}`,
      ], { stdio: ["pipe", "pipe", "pipe"] })
    : spawn(expand(c.command), args, { cwd: expand(cfg.vaultDir), env: { ...process.env, PATH: path }, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.end(text);
  return new Promise((resolve, reject) => {
    let out = "", err = "";
    child.stdout.on("data", d => { if (out.length < 400_000) out += d; });
    child.stderr.on("data", d => { if (err.length < 20_000) err += d; });
    const timer = setTimeout(() => { child.kill("SIGTERM"); reject(new Error(`timed out after ${c.timeoutMin ?? 30} min`)); }, (c.timeoutMin ?? 30) * 60_000);
    child.on("error", e => { clearTimeout(timer); reject(e); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve(out || "(no output)");
      else reject(new Error(`claude ${signal ? `was stopped (${signal})` : `exited ${code}`}${(err || out).trim() ? `: ${(err || out).trim().slice(-500)}` : ""}`));
    });
  });
}

/** Antigravity CLI (`agy`) headless in the vault. */
export function runAntigravity(text: string, opts: { extraArgs?: string[]; timeoutMin?: number } = {}): Promise<string> {
  const cfg = loadConfig().board!.agents!;
  const a = { ...cfg.antigravity!, timeoutMin: opts.timeoutMin ?? cfg.antigravity!.timeoutMin };
  const args = ["--output-format", "text", ...(a.args ?? []), ...(opts.extraArgs ?? []), `--print=${text}`];
  const path = `${join(homedir(), ".local/bin")}:/opt/homebrew/bin:${process.env.PATH ?? ""}`;
  const child = a.ssh
    ? spawn("ssh", [
        "-i", expand(a.ssh.identity), "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "ServerAliveInterval=30",
        a.ssh.host,
        `cd ${sh(expand(cfg.vaultDir))} && PATH=${sh(path)} exec ${[expand(a.command), ...args].map(sh).join(" ")}`,
      ], { stdio: ["ignore", "pipe", "pipe"] })
    : spawn(expand(a.command), args, { cwd: expand(cfg.vaultDir), env: { ...process.env, PATH: path }, stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    let out = "", err = "";
    child.stdout.on("data", d => { if (out.length < 400_000) out += d; });
    child.stderr.on("data", d => { if (err.length < 20_000) err += d; });
    const timer = setTimeout(() => { child.kill("SIGTERM"); reject(new Error(`timed out after ${a.timeoutMin ?? 30} min`)); }, (a.timeoutMin ?? 30) * 60_000);
    child.on("error", e => { clearTimeout(timer); reject(e); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve(out || "(no output)");
      else reject(new Error(`antigravity ${signal ? `was stopped (${signal})` : `exited ${code}`}${(err || out).trim() ? `: ${(err || out).trim().slice(-500)}` : ""}`));
    });
  });
}

async function runHermes(text: string): Promise<string> {
  const h = loadConfig().board!.agents!.hermes!;
  // The key is read from Hermes' own .env on this machine, so it never has to be copied anywhere.
  const env = readFileSync(expand(h.envFile), "utf8");
  const key = new RegExp(`^${h.keyVar ?? "API_SERVER_KEY"}=(.*)$`, "m").exec(env)?.[1]?.trim().replace(/^["']|["']$/g, "");
  if (!key) throw new Error(`no ${h.keyVar ?? "API_SERVER_KEY"} in ${h.envFile}`);
  const res = await fetch(h.url, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ model: h.model ?? "hermes-agent", messages: [{ role: "user", content: text }] }),
    signal: AbortSignal.timeout((h.timeoutMin ?? 10) * 60_000),
  });
  if (!res.ok) throw new Error(`Hermes ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return json.choices?.[0]?.message?.content ?? "(no answer)";
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "run";
const shortId = (id: string) => id.replace(/-/g, "").slice(0, 8);

function saveResult(card: Card, text: string, started: number): string {
  const dir = expand(loadConfig().board!.agents!.resultsDir);
  mkdirSync(dir, { recursive: true });
  const day = new Date(started).toISOString().slice(0, 10);
  const name = `${day}-${slug(card.title)}-${randomUUID()}-${shortId(card.id)}.md`;
  const body = [
    "---",
    `title: ${JSON.stringify(card.title)}`,
    `agent: ${card.agent}`,
    `card: ${card.url ?? card.id}`,
    `started: ${new Date(started).toISOString()}`,
    `finished: ${new Date().toISOString()}`,
    "---",
    "",
    card.request ? `> ${card.request.replace(/\n/g, "\n> ")}\n` : "",
    text.trim(),
    "",
  ].join("\n");
  writeFileSync(join(dir, name), body);
  return name;
}

/** The newest saved result for a card, or null. */
export function latestResult(id: string): { file: string; text: string } | null {
  const dir = expand(loadConfig().board?.agents?.resultsDir ?? "");
  let files: string[];
  try { files = readdirSync(dir); } catch { return null; }
  const suffix = `-${shortId(id)}.md`;
  let file: string | undefined;
  let newest = -Infinity;
  for (const name of files) {
    if (!name.endsWith(suffix)) continue;
    const info = statSync(join(dir, name), { throwIfNoEntry: false });
    if (info?.isFile() && info.mtimeMs > newest) {
      file = name;
      newest = info.mtimeMs;
    }
  }
  return file ? savedResult(id, file) : null;
}

export function savedResult(id: string, file: string): { file: string; text: string } | null {
  const dir = expand(loadConfig().board?.agents?.resultsDir ?? "");
  if (!dir || basename(file) !== file || !file.endsWith(`-${shortId(id)}.md`)) return null;
  try { return { file, text: readFileSync(/* turbopackIgnore: true */ join(dir, file), "utf8") }; }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}
