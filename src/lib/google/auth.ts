import { readFileSync } from "node:fs";
import { homedir } from "node:os";

// Reads an "authorized_user" token file (client_id, client_secret, refresh_token) and mints access tokens.
// The file is only ever READ: refreshed access tokens live in memory, so the file can be shared with another
// tool (e.g. Hermes) without the two fighting over it. Create one with `npm run google-auth`.

type TokenFile = { client_id: string; client_secret: string; refresh_token: string; token_uri?: string };

let cached: { token: string; expires: number } | null = null;

export function tokenPath(): string | null {
  const p = process.env.GOOGLE_TOKEN_PATH;
  if (!p) return null;
  return p.startsWith("~/") ? homedir() + p.slice(1) : p;
}

export function hasGoogleCredentials(): boolean {
  return tokenPath() !== null;
}

export async function accessToken(signal?: AbortSignal | null): Promise<string> {
  if (cached && Date.now() < cached.expires - 60_000) return cached.token;
  const path = tokenPath();
  if (!path) throw new Error("GOOGLE_TOKEN_PATH is not set");
  const file = JSON.parse(readFileSync(/* turbopackIgnore: true */ path, "utf8")) as TokenFile;
  if (!file.refresh_token || !file.client_id) throw new Error(`${path} is not an authorized_user token file`);
  const res = await fetch(file.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST",
    signal,
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: file.client_id, client_secret: file.client_secret,
      refresh_token: file.refresh_token, grant_type: "refresh_token",
    }),
  });
  if (!res.ok) throw new Error(`Google token refresh failed: ${res.status} ${await res.text()}`);
  const json = (await res.json()) as { access_token: string; expires_in: number };
  cached = { token: json.access_token, expires: Date.now() + json.expires_in * 1000 };
  return cached.token;
}

export async function googleFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const token = await accessToken(init.signal);
  const res = await fetch(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } });
  if (res.status === 401) cached = null;
  return res;
}
