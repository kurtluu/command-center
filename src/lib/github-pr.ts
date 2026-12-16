export function githubPullPath(link: string | null): string | null {
  if (!link || !URL.canParse(link)) return null;
  const url = new URL(link);
  if (url.origin !== "https://github.com" || url.username || url.password) return null;
  const match = /^\/([a-z\d-]+)\/([a-z\d_.-]+)\/pull\/([1-9]\d*)\/?$/i.exec(url.pathname);
  if (!match) return null;
  const [, owner, repo, number] = match;
  return `/repos/${owner.toLowerCase()}/${repo.toLowerCase()}/pulls/${number}`;
}

async function github<T>(path: string, token: string, timeoutMs = 10_000): Promise<T> {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}` },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`GitHub HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export type GithubPullState = "open" | "merged" | "closed";

async function getGithubPullState(path: string, token: string, timeoutMs?: number): Promise<GithubPullState | undefined> {
  const { merged, state } = await github<{ merged?: boolean; state?: string }>(path, token, timeoutMs);
  if (merged === true) return "merged";
  if (state === "open" || (state === "closed" && merged === false)) return state;
}

export async function isGithubPullMerged(path: string, token: string): Promise<boolean> {
  return (await getGithubPullState(path, token)) === "merged";
}

const boardPullStates = new Map<string, Promise<GithubPullState | undefined>>();

export function getBoardPullState(path: string, token: string) {
  const cached = boardPullStates.get(path);
  if (cached) return cached;
  const pending = getGithubPullState(path, token, 2_000).catch(() => undefined).then(state => {
    setTimeout(() => boardPullStates.delete(path), 60_000).unref();
    return state;
  });
  boardPullStates.set(path, pending);
  return pending;
}

export async function findGithubPullByMarker(marker: string, owner: string, token: string): Promise<string | null> {
  const query = new URLSearchParams({ q: `is:pr in:body user:${owner} "${marker.slice("Card: ".length)}"`, per_page: "100" });
  const result = await github<{
    incomplete_results: boolean;
    total_count: number;
    items: { body: string | null; html_url: string; pull_request?: object }[];
  }>(`/search/issues?${query}`, token);
  if (result.incomplete_results || result.total_count > result.items.length) return null;
  const repoPrefix = `/repos/${owner.toLowerCase()}/`;
  const matches = result.items.filter(item => item.pull_request && githubPullPath(item.html_url)?.startsWith(repoPrefix)
    && item.body?.split(/\r?\n/).some(line => line.trim() === marker));
  return matches.length === 1 ? matches[0].html_url : null;
}
