import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { Card } from "./board-shared.ts";

export type AgentWorktree = { cwd: string; branch: string; repo: string; base: string };

const exec = promisify(execFile);
const expand = (path: string) => path.startsWith("~/") ? join(homedir(), path.slice(2)) : resolve(path);

async function git(cwd: string, ...args: string[]): Promise<string> {
  try {
    const path = `${join(homedir(), ".local/bin")}:/opt/homebrew/bin:${process.env.PATH ?? ""}`;
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: path, GIT_TERMINAL_PROMPT: "0" };
    delete env.GITHUB_TOKEN;
    delete env.GH_TOKEN;
    const { stdout } = await exec("git", args, {
      cwd, env, timeout: 60_000,
    });
    return stdout.trimEnd();
  } catch {
    throw new Error(`Git ${args[0]} failed while preparing or checking the agent worktree.`);
  }
}

const inside = (parent: string, child: string) => {
  const rel = relative(parent, child);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
};

async function realLocation(path: string): Promise<string> {
  try {
    await lstat(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return join(await realLocation(dirname(path)), relative(dirname(path), path));
  }
  return realpath(path);
}

export function isRepositoryCard(card: Pick<Card, "projectId" | "request">, repoProjectIds: readonly string[] = []): boolean {
  const normalize = (id: string) => id.toLowerCase().replace(/-/g, "");
  const projectId = card.projectId && normalize(card.projectId);
  return Boolean(projectId && repoProjectIds.some(id => normalize(id) === projectId))
    || /^Workspace:[ \t]*command-center[ \t]*\r?$/im.test(card.request ?? "");
}

export async function isInDeployment(vaultDir: string, deployment = process.cwd()): Promise<boolean> {
  return inside(await realLocation(deployment), await realLocation(expand(vaultDir)));
}

export async function createAgentWorktree(cardId: string, worktreesDir = "~/command-center-worktrees", deployment = process.cwd(), repoDir?: string): Promise<AgentWorktree> {
  let repo: string;
  try {
    repo = await realLocation(await git(repoDir ? expand(repoDir) : deployment, "rev-parse", "--show-toplevel"));
  } catch {
    throw new Error("No Git source checkout for agent worktrees. Set board.agents.repoDir to a Command Center clone.");
  }
  const root = await realLocation(expand(worktreesDir));
  if (inside(await realLocation(deployment), root)) throw new Error("Run worktrees must be outside the deployment checkout.");
  if (inside(repo, root)) throw new Error("Run worktrees must be outside the Git source checkout.");
  const run = `${cardId.replace(/[^a-zA-Z0-9-]/g, "-").slice(0, 40)}-${randomUUID()}`;
  const branch = `board/${run}`;
  const cwd = join(root, run);

  await git(repo, "fetch", "--no-tags", "origin", "refs/heads/main:refs/remotes/origin/main");
  const base = await git(repo, "rev-parse", "refs/remotes/origin/main");
  await mkdir(root, { recursive: true, mode: 0o700 });
  await git(repo, "worktree", "add", "-b", branch, cwd, base);
  return { cwd, branch, repo, base };
}

/** Remove only the clean, unchanged or pushed workspace. Keep the branch for recovery. */
export async function removeFinishedWorktree({ cwd, branch, repo, base }: AgentWorktree): Promise<boolean> {
  try {
    if (await git(cwd, "status", "--porcelain", "--untracked-files=all", "--ignored") !== "") return false;
    if (await git(cwd, "symbolic-ref", "HEAD") !== `refs/heads/${branch}`) return false;
    const head = await git(cwd, "rev-parse", "HEAD");
    if (head !== base) {
      const ref = `refs/heads/${branch}`;
      if (await git(repo, "ls-remote", "--refs", "origin", ref) !== `${head}\t${ref}`) return false;
    }
    await git(repo, "worktree", "remove", cwd);
    return true;
  } catch {
    return false;
  }
}
