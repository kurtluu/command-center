import { spawn, type ChildProcessByStdio } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { assertAifredJrConfigured, dispatchToAifredJr } from "./aifred-jr.ts";
import { createAgentWorktree, isInDeployment, isRepositoryCard, removeFinishedWorktree, type AgentWorktree } from "./agent-worktrees.ts";
import { clearAutoFollowUp, readAutoFollowUp, saveAutoFollowUp } from "./board-activity.ts";
import { saveRun, type RunStatus } from "./board-runs.ts";
import { beginAutoRun, disarmPreviousRunPull, getAgentCard, listWeekAutoCards, setAgentState, setCardContextUrl, type AutoRunSelection } from "./board.ts";
import { AGENTS, AIFRED_JR, COMMENT_LIMIT, isContextUrl, isLinusWebhookAgent, type AgentName, type Card, type RoutableAgentName } from "./board-shared.ts";
import { loadConfig } from "./config.ts";
import { AUTO_DISPATCH_CONFIRMATION, LINUS_DISPATCH_CONFIRMATION, newEmmyPrMarker } from "./emmy-pr.ts";
import { hasNotion } from "./notion.ts";
import { cancellable, running } from "./run-state.ts";
import type { CliAgentConfig } from "./types.ts";
import { loopFinished, loopStarted, registerLoop } from "./loop-status.ts";

// Runs an agent card when you press Run. Local agents save a Markdown result and move to Needs review;
// Linus runs externally and moves to Waiting after webhook delivery. Failures move to Waiting with an error.
// Active runs are not queued or resumed. The board treats a run lost on restart as interrupted.

const expand = (p: string) => (p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);
export { isRunning } from "./run-state.ts";
export { latestResult, savedResult } from "./board-runs.ts";

function prompt(card: Card, worktree?: AgentWorktree, prMarker?: string): string {
  return [
    `You're running as an agent card from the user's Command Center board.`,
    ``,
    `Task: ${card.title}${card.subtitle ? ` (${card.subtitle})` : ""}`,
    card.request ? `\n${card.request}` : "",
    ``,
    `Rules: never send, post, apply or publish anything outward-facing (emails, messages, LinkedIn, applications). Write a draft instead and say where it is.`,
    worktree
      ? `Your only repository workspace is ${worktree.cwd}. Do all repository work there, including terminal commands. Never use or edit the live Command Center checkout, even if the task asks you to. Stay on ${worktree.branch}; commit your changes, push only that branch with git push -u origin ${worktree.branch}, and open a GitHub pull request against main (for example with gh pr create --base main).${prMarker ? ` Include this exact line in the PR body:\n\n${prMarker}\n` : ""} Do not merge the pull request or push to any other branch.`
      : `This run is not a repository workspace. Never use or edit the live Command Center checkout and don't push to git. If this task requires Command Center repository work, stop and ask for a run with Workspace: command-center.`,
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
  if (!AGENTS.includes(agent)) throw new Error("Select a supported agent before running the card.");
  if (agent === AIFRED_JR) { assertAifredJrConfigured(); return; }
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

export async function startRoutedRun(id: string, preserveContextUrl = false): Promise<void> {
  await startCardRun(id, undefined, true, preserveContextUrl);
}

function preservesPreviousPrTracking(card: Card): boolean {
  return card.agent === AIFRED_JR && card.column !== "done";
}

async function startCardRun(id: string, followUp?: string, routed = false, preserveContextUrl = false): Promise<void> {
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
  const preservePrTracking = preservesPreviousPrTracking(card);
  const realFollowUp = real && (followUp !== undefined || routedRequest !== undefined);
  const awaitDelivery = realFollowUp && isLinusWebhookAgent(card.agent);
  let restorePreviousPull: (() => Promise<void>) | undefined;
  try {
    if (realFollowUp && !preservePrTracking) restorePreviousPull = await disarmPreviousRunPull(id);
    if (!awaitDelivery) {
      await setAgentState(id, "Running", preservePrTracking ? undefined : "", undefined, { preservePrTracking });
      if (card.contextUrl && !preserveContextUrl) await saveRunContext(id, null);
    }
    if (routedRequest !== undefined && !awaitDelivery) clearAutoFollowUp(id);
  } catch (e) {
    await restorePreviousPull?.().catch(() => {});
    running.delete(id);
    throw e;
  }
  const run = runCard(card, awaitDelivery, restorePreviousPull, awaitDelivery && Boolean(card.contextUrl) && !preserveContextUrl);
  if (awaitDelivery) {
    await run;
    if (routedRequest !== undefined) clearAutoFollowUp(id);
  }
}

export async function cancelRun(id: string): Promise<boolean> {
  const run = cancellable.get(id);
  if (!run) return false;
  await run.cancel();
  return true;
}

type Cancellation = (cancel?: () => void, stop?: () => void) => void;

function runCard(card: Card, awaitDelivery = false, restorePreviousPull?: () => Promise<void>, clearContextOnAcceptance = false) {
  const { id } = card;
  const started = running.get(id) ?? Date.now();
  const sample = !hasNotion();
  let cancelled = false;
  const onCancel: Cancellation = (cancel, stop) => {
    if (!cancel) cancellable.delete(id);
    else cancellable.set(id, {
      stop,
      cancel: () => {
        cancel();
        cancelled = true;
        cancellable.delete(id);
        return done;
      },
    });
  };
  const done = (async () => {
    let text: string;
    let status: RunStatus;
    let deliveryError: unknown;
    let worktree: AgentWorktree | undefined;
    let prMarker: string | undefined;
    let orcaCallId: string | undefined;
    try {
      if (isLinusWebhookAgent(card.agent)) {
        text = sample
          ? card.agent === "Auto"
            ? "Sample run only — connect Notion to send Auto cards to Linus for routing."
            : "Sample run only — connect Notion to send cards to Linus."
          : await runLinus(card, awaitDelivery, clearContextOnAcceptance);
        status = sample ? "completed" : "dispatched";
      } else if (sample) {
        text = await fakeRun(card, card.agent === "Aifred" ? undefined : onCancel);
        status = "completed";
      } else if (card.agent === AIFRED_JR) {
        prMarker = newEmmyPrMarker(id);
        const receipt = await dispatchToAifredJr({ cardId: id, request: card.request ?? "", prMarker });
        orcaCallId = receipt.callId;
        if (receipt.status === "queued") {
          text = `Queued for Aifred Jr in Orca. The board will track the matching pull request.\n${prMarker}`;
          status = "dispatched";
        } else {
          const reasons = {
            duplicate: "Orca marked this call as a duplicate.",
            ignored: "Orca ignored this call. Check the automation's webhook filters.",
            paused: "The Orca webhook is paused.",
          };
          text = `Run failed: ${reasons[receipt.status]} No new run was queued.`;
          status = "failed";
        }
      } else {
        const cfg = loadConfig().board!.agents!;
        const agent = card.agent === "Aifred" ? cfg.hermes?.cli ?? { command: "hermes", timeoutMin: cfg.hermes?.timeoutMin }
          : card.agent === "Antigravity" ? cfg.antigravity : cfg.claude;
        if (isRepositoryCard(card, cfg.repoProjectIds)) {
          if (!agent) throw new Error("This agent is not configured.");
          if (card.agent === "Aifred" && agent.ssh) {
            throw new Error("Aifred repository runs require a local Hermes CLI so cancellation can stop the agent.");
          }
          if (agent.ssh && !["localhost", "127.0.0.1", "::1"].includes(agent.ssh.host)) {
            throw new Error("Repository worktrees require a local agent or SSH to the same machine.");
          }
          worktree = await createAgentWorktree(id, cfg.worktreesDir, process.cwd(), cfg.repoDir);
          prMarker = newEmmyPrMarker(id);
        } else if (card.agent !== "Aifred" && !agent?.ssh && await isInDeployment(cfg.vaultDir)) {
          throw new Error("board.agents.vaultDir cannot be inside the live Command Center checkout. Use a notes folder or mark the card as repository work.");
        }

        if (card.agent === "Aifred" && !worktree) {
          const result = await runHermes(prompt(card));
          text = result.text;
          if (result.contextUrl) await saveRunContext(id, result.contextUrl);
        } else {
          const input = prompt(card, worktree, prMarker);
          text = card.agent === "Aifred" ? await runHermesCli(input, agent!, worktree!.cwd, onCancel)
            : card.agent === "Antigravity" ? await runAntigravity(input, onCancel, worktree?.cwd)
            : await runClaude(input, { onCancel, cwd: worktree?.cwd, guardVault: !worktree });
        }
        status = "completed";
      }
    } catch (e) {
      text = `Run failed: ${(e as Error).message}`;
      status = "failed";
      deliveryError = e;
    }
    if (cancelled) {
      text = status === "completed" && text.trim() ? `Run cancelled.\n\n${text.trim()}` : "Run cancelled.";
      status = "cancelled";
    }
    const retained = worktree && (status !== "completed" || !await removeFinishedWorktree(worktree))
      ? `Worktree kept at ${worktree.cwd} (branch ${worktree.branch}).`
      : undefined;
    if (retained) text += `\n\n${retained}`;

    let file: string | undefined;
    try {
      file = saveRun(card, status === "dispatched" ? text.split("\n", 1)[0] : text, status, started, sample, orcaCallId);
    } catch {
      console.error("Could not save agent run output.");
    }
    if (awaitDelivery && status === "failed") {
      if (!(deliveryError instanceof UncertainLinusDeliveryError)) await restorePreviousPull?.().catch(() => {});
      await setAgentState(id, "Waiting", undefined, { text, file }).catch(() => {});
      throw deliveryError;
    }
    if (isLinusWebhookAgent(card.agent)) {
      await setAgentState(id, "Waiting", text, undefined, { reason: status === "dispatched" ? "dispatched" : undefined }).catch(() => {
        if (status === "dispatched") console.error("Linus accepted the card, but Command Center couldn't save the dispatch confirmation.");
      });
    } else if (status === "dispatched") {
      await setAgentState(id, "Waiting", text, { text: text.split("\n", 1)[0], file }, { reason: "dispatched" });
    } else if (status === "completed") {
      const summary = text.trim().slice(-1500) || "Agent completed without output."; // the summary is asked for last
      const notionResult = sample ? summary : [summary, prMarker, `Full result: ${file ?? "(not saved)"}`].filter(Boolean).join("\n\n");
      await setAgentState(id, "Needs review", notionResult, { text: summary, file });
    } else {
      const summary = status === "cancelled" ? ["Run cancelled.", retained].filter(Boolean).join("\n\n") : text;
      await setAgentState(id, "Waiting", summary, { text: summary, file }, { preservePrTracking: preservesPreviousPrTracking(card) });
    }
  })().finally(() => {
    cancellable.delete(id);
    running.delete(id);
  });
  if (!awaitDelivery) void done.catch(() => console.error("Could not update agent card after run."));
  return done;
}

class UncertainLinusDeliveryError extends Error {}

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

type ContextResponse = { context_url?: unknown; session_url?: unknown; url?: unknown; session_id?: unknown };

async function saveRunContext(id: string, url: string | null, expectedUrl?: string) {
  try { await setCardContextUrl(id, url, expectedUrl); }
  catch { console.error("[agent-run] Couldn't save the conversation URL."); }
}

async function runLinus(card: Card, followUp: boolean, clearContextOnAcceptance: boolean): Promise<string> {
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
    throw new UncertainLinusDeliveryError("Couldn't reach the Linus webhook. Check EMMY_WEBHOOK_URL and the server's network connection.");
  }
  if (!res.ok) {
    void res.body?.cancel().catch(() => {});
    const message = `Linus webhook returned HTTP ${res.status}. Check the webhook settings in Devin.`;
    if (res.status >= 500) throw new UncertainLinusDeliveryError(message);
    if (pending) clearAutoFollowUp(card.id);
    throw new Error(message);
  }
  let contextUrl: string | undefined;
  if (res.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    const json: ContextResponse | null = await res.json().catch(() => null);
    const sessionId = json?.session_id;
    contextUrl = [json?.context_url, json?.session_url, json?.url].find(isContextUrl)
      ?? (typeof sessionId === "string" && /^[\w-]+$/.test(sessionId) ? `https://app.devin.ai/sessions/${sessionId}` : undefined);
  } else {
    void res.body?.cancel().catch(() => {});
  }
  if (contextUrl) await saveRunContext(card.id, contextUrl);
  else if (clearContextOnAcceptance && card.contextUrl) await saveRunContext(card.id, null, card.contextUrl);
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
  if (card.contextUrl) await saveRunContext(card.id, null);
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
  registerLoop("auto-run", 30 * 60_000);
  const tick = async () => {
    loopStarted("auto-run");
    try { await runReadyAutoCards(); loopFinished("auto-run"); }
    catch (err) { console.error("[auto-run] Check failed:", err); loopFinished("auto-run", err); }
    setTimeout(tick, 30 * 60_000).unref();
  };
  void tick();
}

const fakeRun = (card: Card, onCancel?: Cancellation) =>
  new Promise<string>(resolve => {
    const timer = setTimeout(() => {
      onCancel?.();
      resolve(`Sample run of "${card.title}" by ${card.agent}.\n\nSummary: nothing was actually run. Connect Notion to run real agents.`);
    }, 4000);
    onCancel?.(() => {
      clearTimeout(timer);
      resolve("");
    });
  });

/** Quote for both the SSH login shell (including Fish) and the invoked POSIX shell. */
const sh = (v: string) => `'${v.replace(/['\\]/g, char => `'\\${char}'`)}'`;

function spawnCli(c: CliAgentConfig, args: string[], cwd: string, detached: boolean, env: Record<string, string> = {}, guardVault = false) {
  const path = `${join(homedir(), ".local/bin")}:/opt/homebrew/bin:${process.env.PATH ?? ""}`;
  const guard = guardVault
    ? `if live=$(cd ${sh(process.cwd())} 2>/dev/null && pwd -P); then case "$(pwd -P)" in "$live"|"$live"/*) echo 'board.agents.vaultDir cannot be inside the live Command Center checkout.' >&2; exit 1;; esac; fi; `
    : "";
  const remote = () => `cd ${sh(cwd)} || exit; ${guard}PATH=${sh(path)} ${Object.entries(env).map(([key, value]) => `${key}=${sh(value)} `).join("")}exec ${[expand(c.command), ...args].map(sh).join(" ")}`;
  if (c.ssh) {
    return spawn("ssh", [
      "-i", expand(c.ssh.identity), "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "ServerAliveInterval=30",
      c.ssh.host,
      `/bin/sh -c ${sh(remote())}`,
    ], { detached, stdio: ["pipe", "pipe", "pipe"] });
  }
  const childEnv: NodeJS.ProcessEnv = { ...process.env, PATH: path, ...env };
  delete childEnv.GITHUB_TOKEN;
  delete childEnv.GH_TOKEN;
  return spawn(expand(c.command), args, { detached, cwd, env: childEnv, stdio: ["pipe", "pipe", "pipe"] });
}

function sendInput(child: ReturnType<typeof spawnCli>, text?: string) {
  child.stdin.on("error", () => {});
  child.stdin.end(text);
}

/** The click-to-run skill buttons (skill-runs.ts) leave cwd unset to run in the vault. */
export function runClaude(text: string, opts: { extraArgs?: string[]; timeoutMin?: number; onCancel?: Cancellation; cwd?: string; guardVault?: boolean } = {}): Promise<string> {
  const cfg = loadConfig().board!.agents!;
  const c = { ...cfg.claude!, timeoutMin: opts.timeoutMin ?? cfg.claude!.timeoutMin };
  const args = ["-p", "--output-format", "text", ...(c.args ?? []), ...(opts.extraArgs ?? [])];
  const detached = !!opts.onCancel && process.platform !== "win32";
  // The request always goes in on stdin, never on a command line, so it is never interpreted by a shell.
  const child = spawnCli(c, args, opts.cwd ?? expand(cfg.vaultDir), detached, {}, opts.guardVault);
  sendInput(child, text);
  return collectOutput(child, "claude", c.timeoutMin ?? 30, detached, opts.onCancel);
}

function runAntigravity(text: string, onCancel: Cancellation, cwd?: string): Promise<string> {
  const cfg = loadConfig().board!.agents!;
  const a = cfg.antigravity!;
  const args = ["--output-format", "text", ...(a.args ?? []), `--print=${text}`];
  const detached = process.platform !== "win32";
  const child = spawnCli(a, args, cwd ?? expand(cfg.vaultDir), detached, {}, !cwd);
  sendInput(child);
  return collectOutput(child, "antigravity", a.timeoutMin ?? 30, detached, onCancel);
}

function runHermesCli(text: string, c: CliAgentConfig, cwd: string, onCancel: Cancellation): Promise<string> {
  const detached = process.platform !== "win32";
  const child = spawnCli(c, ["chat", "--quiet", ...(c.args ?? []), "--query-file", "-"], cwd, detached, {
    TERMINAL_ENV: "local", TERMINAL_CWD: cwd,
  });
  sendInput(child, text);
  return collectOutput(child, "hermes", c.timeoutMin ?? 10, detached, onCancel);
}

function collectOutput(child: ChildProcessByStdio<Writable | null, Readable, Readable>, agent: string, timeoutMin: number, detached: boolean, onCancel?: Cancellation): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = "", err = "";
    let cancelled = false;
    const stop = (signal: NodeJS.Signals) => {
      if (detached && child.pid) {
        try { process.kill(-child.pid, signal); }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e; }
      } else child.kill(signal);
    };
    const kill = () => stop("SIGKILL");
    if (child.pid) onCancel?.(() => {
      kill();
      cancelled = true;
    }, kill);
    child.stdout.on("data", d => { if (out.length < 400_000) out += d; });
    child.stderr.on("data", d => { if (err.length < 20_000) err += d; });
    const finish = () => { clearTimeout(timer); onCancel?.(); };
    const timer = setTimeout(() => {
      finish();
      try { stop(detached ? "SIGKILL" : "SIGTERM"); }
      catch (e) { reject(e); return; }
      reject(new Error(`timed out after ${timeoutMin} min`));
    }, timeoutMin * 60_000);
    child.on("error", e => { finish(); reject(e); });
    child.on("close", (code, signal) => {
      finish();
      if (cancelled) resolve(out);
      else if (code === 0) resolve(out || "(no output)");
      else reject(new Error(`${agent} ${signal ? `was stopped (${signal})` : `exited ${code}`}${(err || out).trim() ? `: ${(err || out).trim().slice(-500)}` : ""}`));
    });
  });
}

async function runHermes(text: string): Promise<{ text: string; contextUrl?: string }> {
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
  const json = (await res.json()) as (ContextResponse & { choices?: { message?: { content?: string } }[] }) | null;
  return {
    text: json?.choices?.[0]?.message?.content ?? "(no answer)",
    contextUrl: [json?.context_url, json?.session_url, json?.url, res.headers.get("x-session-url")].find(isContextUrl),
  };
}
