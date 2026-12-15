export function githubPullPath(link: string | null): string | null {
  if (!link || !URL.canParse(link)) return null;
  const url = new URL(link);
  if (url.origin !== "https://github.com" || url.username || url.password) return null;
  const match = /^\/([a-z\d-]+)\/([a-z\d_.-]+)\/pull\/([1-9]\d*)\/?$/i.exec(url.pathname);
  if (!match) return null;
  const [, owner, repo, number] = match;
  return `/repos/${owner.toLowerCase()}/${repo.toLowerCase()}/pulls/${number}`;
}

export async function isGithubPullMerged(path: string, token: string): Promise<boolean> {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}` },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`GitHub HTTP ${res.status}`);
  }
  return (await res.json() as { merged?: boolean }).merged === true;
}
