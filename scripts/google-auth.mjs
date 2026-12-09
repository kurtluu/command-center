#!/usr/bin/env node
// One-time Google sign-in for Command Center (OAuth "installed app" loopback flow with PKCE).
//
//   npm run google-auth -- /path/to/client_secret_XXXX.json [--out ~/.config/command-center/google-token.json]
//
// The client secret file comes from Google Cloud Console → APIs & Services → Credentials →
// Create credentials → OAuth client ID → "Desktop app". The result is an authorized_user token file;
// point GOOGLE_TOKEN_PATH at it. Scopes: read your calendar; read/write Google Sheets (for the
// Calendar Analysis write-back and, later, the Apps tab).
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { dirname } from "node:path";
import { homedir } from "node:os";
import { randomBytes, createHash } from "node:crypto";
import { spawn } from "node:child_process";

const SCOPES = [
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/spreadsheets",
];

const args = process.argv.slice(2);
const secretPath = args.find(a => !a.startsWith("--"));
const outIdx = args.indexOf("--out");
const expand = p => (p.startsWith("~/") ? homedir() + p.slice(1) : p);
const outPath = expand(outIdx >= 0 ? args[outIdx + 1] : "~/.config/command-center/google-token.json");
if (!secretPath) {
  console.error("Usage: npm run google-auth -- /path/to/client_secret.json [--out path]");
  process.exit(1);
}
const secret = JSON.parse(readFileSync(expand(secretPath), "utf8"));
const { client_id, client_secret } = secret.installed || secret.web || {};
if (!client_id) { console.error("That file has no installed/web client_id. Create a 'Desktop app' OAuth client."); process.exit(1); }

const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const state = randomBytes(16).toString("hex");

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname !== "/callback") { res.writeHead(404).end(); return; }
  if (url.searchParams.get("state") !== state) { res.writeHead(400).end("State mismatch"); return; }
  const code = url.searchParams.get("code");
  if (!code) { res.writeHead(400).end(url.searchParams.get("error") || "No code"); finish(1); return; }
  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code, client_id, client_secret, code_verifier: verifier, grant_type: "authorization_code", redirect_uri: redirectUri,
      }),
    });
    const json = await tokenRes.json();
    if (!tokenRes.ok || !json.refresh_token) throw new Error(JSON.stringify(json));
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify({
      type: "authorized_user", client_id, client_secret, refresh_token: json.refresh_token,
      token_uri: "https://oauth2.googleapis.com/token", scopes: SCOPES,
    }, null, 2));
    chmodSync(outPath, 0o600);
    res.writeHead(200, { "content-type": "text/html" }).end("<h2>Command Center is connected. You can close this tab.</h2>");
    console.log(`\nSaved ${outPath}\nAdd to .env.local:  GOOGLE_TOKEN_PATH=${outPath}`);
    finish(0);
  } catch (err) {
    res.writeHead(500).end("Token exchange failed. See the terminal.");
    console.error("Token exchange failed:", err.message);
    finish(1);
  }
});

let redirectUri;
server.listen(0, "127.0.0.1", () => {
  redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
  const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  auth.search = new URLSearchParams({
    client_id, redirect_uri: redirectUri, response_type: "code", scope: SCOPES.join(" "),
    access_type: "offline", prompt: "consent", code_challenge: challenge, code_challenge_method: "S256", state,
  }).toString();
  console.log("Opening Google sign-in. If nothing opens, visit:\n\n" + auth + "\n");
  spawn("open", [auth.toString()], { stdio: "ignore", detached: true }).on("error", () => {});
});

function finish(code) { setTimeout(() => { server.close(); process.exit(code); }, 300); }
