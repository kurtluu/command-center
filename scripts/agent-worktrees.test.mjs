import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { createAgentWorktree, isRepositoryCard, removeFinishedWorktree } from "../src/lib/agent-worktrees.ts";
import { isRunning, startRun } from "../src/lib/agents.ts";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" }).trim();

function repository(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agent-worktrees-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, "init", "--bare", "--initial-branch=main", "origin");
  const remote = join(dir, "origin");
  git(dir, "clone", remote, "source");
  const source = join(dir, "source");
  git(source, "config", "user.name", "Board tests");
  git(source, "config", "user.email", "board-tests@example.com");
  writeFileSync(join(source, ".gitignore"), "*.ignored\n");
  writeFileSync(join(source, "tracked"), "live\n");
  git(source, "add", ".");
  git(source, "commit", "-m", "Initial commit");
  git(source, "push", "origin", "main");
  git(dir, "clone", remote, "live");
  const live = join(dir, "live");
  git(live, "config", "user.name", "Board tests");
  git(live, "config", "user.email", "board-tests@example.com");
  return { dir, live, remote, source, root: join(dir, "agent worktrees") };
}

test("only explicitly marked cards or configured projects select the repo", () => {
  assert.equal(isRepositoryCard({ projectId: null, request: "Summarize my notes on command-center." }), false);
  assert.equal(isRepositoryCard({ projectId: null, request: "Task details\r\nWorkspace: command-center\r\n" }), true);
  assert.equal(isRepositoryCard({ projectId: "ABC-123" }, ["abc123"]), true);
  assert.equal(isRepositoryCard({ projectId: "elsewhere" }, ["abc123"]), false);
});

test("worktrees start from freshly fetched main without touching the live branch or files", async t => {
  const { dir, live, root, source } = repository(t);
  const liveHead = git(live, "rev-parse", "HEAD");
  writeFileSync(join(source, "tracked"), "new origin\n");
  git(source, "commit", "-am", "Update main");
  git(source, "push", "origin", "main");
  writeFileSync(join(live, "tracked"), "live-only edit\n");
  const first = await createAgentWorktree("../card", root, live);
  const second = await createAgentWorktree("../card", root, live);
  assert.notEqual(first.cwd, second.cwd);
  assert.notEqual(first.branch, second.branch);
  assert.equal(git(first.cwd, "branch", "--show-current"), first.branch);
  assert.equal(git(first.cwd, "rev-parse", "HEAD"), git(source, "rev-parse", "HEAD"));
  assert.equal(readFileSync(join(first.cwd, "tracked"), "utf8"), "new origin\n");
  assert.equal(git(live, "branch", "--show-current"), "main");
  assert.equal(git(live, "rev-parse", "HEAD"), liveHead);
  assert.equal(readFileSync(join(live, "tracked"), "utf8"), "live-only edit\n");
  const alias = join(dir, "alias");
  symlinkSync(live, alias, "dir");
  await assert.rejects(createAgentWorktree("card", join(alias, "nested"), live), /outside the deployment/);
});

test("cleanup keeps dirty and unpushed work and removes only safe worktrees", async t => {
  const { live, root } = repository(t);
  const clean = await createAgentWorktree("clean", root, live);
  assert.equal(await removeFinishedWorktree(clean), true);
  assert.equal(existsSync(clean.cwd), false);

  const work = await createAgentWorktree("card", root, live);
  const ignored = join(work.cwd, "local.ignored");
  writeFileSync(ignored, "ignored data");
  assert.equal(await removeFinishedWorktree(work), false);
  rmSync(ignored);
  writeFileSync(join(work.cwd, "tracked"), "agent edits\n");
  assert.equal(await removeFinishedWorktree(work), false);
  git(work.cwd, "commit", "-am", "Agent changes");
  assert.equal(await removeFinishedWorktree(work), false);
  assert.equal(existsSync(work.cwd), true);
  git(work.cwd, "push", "-u", "origin", work.branch);
  assert.equal(await removeFinishedWorktree(work), true);
  assert.equal(existsSync(work.cwd), false);
  assert.equal(git(live, "branch", "--list", work.branch), work.branch);
  assert.equal(git(live, "status", "--porcelain"), "");
});

test("a deployment without Git metadata can use a separate source checkout", async t => {
  const { dir, live, root } = repository(t);
  const deployment = join(dir, "rsync");
  mkdirSync(deployment);
  await assert.rejects(createAgentWorktree("card", root, deployment), /board\.agents\.repoDir/);
  await assert.rejects(createAgentWorktree("card", join(deployment, "worktrees"), deployment, live), /outside the deployment/);
  const work = await createAgentWorktree("card", root, deployment, live);
  assert.equal(git(work.cwd, "rev-parse", "HEAD"), git(live, "rev-parse", "origin/main"));
  assert.equal(existsSync(join(deployment, ".git")), false);
});

test("local board runs honor repo worktrees and relative SSH vaults", { skip: process.platform === "win32" }, async t => {
  const { dir, live, root } = repository(t);
  const config = JSON.parse(readFileSync("config/command-center.example.json", "utf8"));
  const command = join(dir, "agent");
  const capture = join(dir, "capture");
  writeFileSync(command, `#!/bin/sh
printf '%s\\n' "$PWD" "$(git branch --show-current)" "$TERMINAL_CWD" "\${GITHUB_TOKEN:-}" "\${GH_TOKEN:-}" > "$CAPTURE"
case "$1" in
  exec) printf '%s\\n' "$@" >> "$CAPTURE"; cat >> "$CAPTURE" ;;
  --output-format) printf '%s\\n' "$@" >> "$CAPTURE" ;;
  *) cat >> "$CAPTURE" ;;
esac
printf '%s\\n' "agent changes" > tracked
printf '%s\\n' "stub result"
`, { mode: 0o700 });
  Object.assign(config.board.agents, {
    worktreesDir: root, vaultDir: dir, resultsDir: dir, claude: { command },
    antigravity: { command }, codex: { command }, hermes: { cli: { command } },
  });
  const env = {
    NOTION_TOKEN: "stub",
    GITHUB_TOKEN: "readonly-board-token",
    GH_TOKEN: "readonly-board-gh-token",
    COMMAND_CENTER_CONFIG: join(dir, "config.json"),
    COMMAND_CENTER_ACTIVITY_DIR: join(dir, "activity"),
    CAPTURE: capture,
    PATH: `${join(dir, "bin")}:${process.env.PATH}`,
    SSH_HOME: dir,
  };
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const originalCwd = process.cwd();
  Object.assign(process.env, env);
  process.chdir(live);
  t.after(() => {
    process.chdir(originalCwd);
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  writeFileSync(env.COMMAND_CENTER_CONFIG, JSON.stringify(config));
  const page = {
    id: "bbb12345-aabb",
    parent: { data_source_id: config.board.notion.tasks },
    last_edited_time: new Date().toISOString(),
    properties: {
      Name: { title: [{ plain_text: "Repo run" }] },
      Agent: { select: { name: "Claude Code" } },
      Status: { status: { name: "This week" } },
      Request: { rich_text: [{ plain_text: "Workspace: command-center" }] },
    },
  };
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith(`/pages/${page.id}`)) {
      if (init.method === "PATCH") Object.assign(page.properties, JSON.parse(init.body).properties);
      return Response.json(page);
    }
    return Response.json({ results: url.includes(config.board.notion.tasks) ? [page] : [], has_more: false });
  });
  const dirs = new Set();
  for (const agent of ["Claude Code", "Antigravity", "Codex", "Aifred"]) {
    page.properties.Agent.select.name = agent;
    await startRun(page.id);
    for (let i = 0; i < 200 && isRunning(page.id); i++) await setTimeout(10);
    assert.equal(isRunning(page.id), false);
    assert.equal(page.properties.Status.status.name, "Needs review");
    const [cwd, branch, terminalCwd, githubToken, ghToken, ...prompt] = readFileSync(capture, "utf8").split("\n");
    assert.ok(cwd.startsWith(`${root}/`));
    assert.ok(!dirs.has(cwd));
    dirs.add(cwd);
    assert.match(branch, /^board\//);
    assert.equal(githubToken, "");
    assert.equal(ghToken, "");
    const promptText = prompt.join("\n");
    if (agent === "Codex") assert.deepEqual(prompt.slice(0, 4), ["exec", "--sandbox", "workspace-write", "-"]);
    assert.ok(promptText.includes(`git push -u origin ${branch}`));
    assert.ok(promptText.includes("gh pr create --base main"));
    const markerMatch = promptText.match(/^Card: ccprbbb12345aabb[a-f0-9]{32}$/m);
    assert.ok(markerMatch, "local repo runs receive a Card PR marker");
    assert.ok(page.properties.Result.rich_text[0].text.content.includes(markerMatch[0]));
    if (agent === "Aifred") assert.equal(terminalCwd, cwd);
    assert.equal(readFileSync(join(cwd, "tracked"), "utf8"), "agent changes\n");
  }
  const beforeCodex = readFileSync(capture, "utf8");
  page.properties.Agent.select.name = "Codex";
  page.properties.Request.rich_text = [{ plain_text: "Draft a note" }];
  await startRun(page.id);
  for (let i = 0; i < 200 && isRunning(page.id); i++) await setTimeout(10);
  assert.equal(page.properties.Status.status.name, "Waiting");
  assert.match(page.properties.Result.rich_text[0].text.content, /Workspace: command-center/);
  assert.equal(readFileSync(capture, "utf8"), beforeCodex);

  const bin = join(dir, "bin");
  const vault = "Kurt's \\notes";
  mkdirSync(bin);
  mkdirSync(join(dir, vault));
  writeFileSync(join(bin, "ssh"), `#!/bin/sh
for last do :; done
case "$last" in
  "/bin/sh -c "*) ;;
  *) echo "Expected explicit POSIX shell for the remote script" >&2; exit 2 ;;
esac
cd "$SSH_HOME" && exec /bin/sh -c "$last"
`, { mode: 0o700 });
  config.board.agents.vaultDir = vault;
  config.board.agents.claude.ssh = { host: "localhost", identity: "unused" };
  writeFileSync(env.COMMAND_CENTER_CONFIG, JSON.stringify(config));
  page.properties.Agent.select.name = "Claude Code";
  page.properties.Request.rich_text = [{ plain_text: "Write a draft in the vault" }];
  await startRun(page.id);
  for (let i = 0; i < 200 && isRunning(page.id); i++) await setTimeout(10);
  assert.equal(page.properties.Status.status.name, "Needs review");
  assert.equal(readFileSync(capture, "utf8").split("\n")[0], join(dir, vault));
  config.board.agents.vaultDir = "live";
  writeFileSync(env.COMMAND_CENTER_CONFIG, JSON.stringify(config));
  page.properties["Pull Request"] = { type: "url", url: "https://github.com/kurtluu/command-center/pull/99" };
  await startRun(page.id);
  for (let i = 0; i < 200 && isRunning(page.id); i++) await setTimeout(10);
  assert.equal(page.properties.Status.status.name, "Waiting");
  assert.equal(page.properties["Pull Request"].url, null, "starting a local rerun clears the previous run's PR");
  assert.match(page.properties.Result.rich_text[0].text.content, /vaultDir cannot be inside/);

  const previousCapture = readFileSync(capture, "utf8");
  const existingWorktrees = git(live, "worktree", "list", "--porcelain");
  config.board.agents.hermes.cli.ssh = { host: "localhost", identity: "unused" };
  writeFileSync(env.COMMAND_CENTER_CONFIG, JSON.stringify(config));
  page.properties.Agent.select.name = "Aifred";
  page.properties.Request.rich_text = [{ plain_text: "Workspace: command-center" }];
  await startRun(page.id);
  for (let i = 0; i < 200 && isRunning(page.id); i++) await setTimeout(10);
  assert.equal(page.properties.Status.status.name, "Waiting");
  assert.match(page.properties.Result.rich_text[0].text.content, /require a local Hermes CLI/);
  assert.equal(readFileSync(capture, "utf8"), previousCapture);
  assert.equal(git(live, "worktree", "list", "--porcelain"), existingWorktrees);
  assert.equal(git(live, "status", "--porcelain"), "");
});
