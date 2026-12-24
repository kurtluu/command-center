// Sanitizing and guarded file access: nothing reaches the browser, and no file is opened, without passing here.
import { lstat, open, readlink } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";

const SECRET_PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*/g, "[redacted]"],
  [/\b(?:sk|rk|pk)[-_][A-Za-z0-9_-]{8,}/g, "[redacted]"],
  [/\b(?:gh[opusr]_|github_pat_|xox[abposr]-|AKIA|AIza|ntn_|secret_|ya29\.)[A-Za-z0-9_.-]{8,}/g, "[redacted]"],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[redacted]"],
  [/\b(authorization|bearer|basic)([:\s]+)(?!\[)(?:bearer\s+|basic\s+)?[^\s,;"']{6,}/gi, "$1$2[redacted]"],
  [/\b([\w.-]*(?:secret|token|passw(?:or)?d|api[-_]?key|access[-_]?key|credential|cookie)[\w.-]*)(["']?\s*[=:]\s*)(?!\[)("[^"]*"|'[^']*'|[^\s,;&]+)/gi, "$1$2[redacted]"],
  [/\b([A-Z][A-Z0-9_]{2,})=("[^"]*"|'[^']*'|\S+)/g, "$1=[redacted]"],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1[redacted]@"],
  [/(https?:\/\/[^\s?#]+)[?#][^\s)\]]*/g, "$1"],
  [/\b(discord|telegram|slack|imessage):[+\w@.-]{5,}/gi, "$1:[redacted]"],
  [/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, "[email]"],
  [/\+\d{10,15}\b/g, "[phone]"],
  [/\b(?=[A-Za-z0-9+_-]*\d)(?=[A-Za-z0-9+_-]*[A-Za-z])[A-Za-z0-9+_-]{32,}={0,2}/g, "[redacted]"],
];
const PRIVATE_PATH = /(?:[~\w.-]*\/)*(?:life\/private|Documents|Desktop|Mobile Documents)\/[^\n"'`),;]*|\blife\/private\b[^\s"'`),;]*/g;

/** One short line that is safe to render: no secrets, private paths, contact details or home directory. */
export function sanitize(value: unknown, max = 200, home = homedir()): string {
  if (typeof value !== "string") return "";
  let text = value.slice(0, 20_000);
  if (home.length > 1) text = text.replaceAll(home, "~");
  text = text.replace(/\/(?:Users|home)\/[^/\s"']+/g, "~");
  for (const [pattern, replacement] of SECRET_PATTERNS) text = text.replace(pattern, replacement);
  text = text.replace(PRIVATE_PATH, "[private path]").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** An error worth showing: the last line of a traceback, otherwise the first line. */
export function errorSummary(value: unknown, home?: string): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const lines = value.trim().split("\n").filter(l => l.trim());
  return sanitize(/^Traceback/m.test(value) ? lines[lines.length - 1] : lines[0], 200, home) || undefined;
}

export const expandHome = (p: string, home = homedir()) => (p === "~" ? home : p.startsWith("~/") ? join(home, p.slice(2)) : resolve(/* turbopackIgnore: true */ p));
export const tildify = (p: string, home = homedir()) => sanitize(p, 300, home);

export class ForbiddenPathError extends Error {}

const BLOCKED_NAMES = /^(\.env(\..*)?|credentials.*|.*\.(pem|key|p12)|id_(rsa|ed25519).*|auth\.json|.*token.*\.json)$/i;

export function isForbidden(path: string, home: string, forbidden: string[] = []): boolean {
  const roots = [join(home, "Documents"), join(home, "Desktop"), join(home, "Library", "Mobile Documents"), ...forbidden.map(f => expandHome(f, home))];
  const lower = path.toLowerCase();
  return lower.includes(`${sep}life${sep}private`)
    || roots.some(root => root !== home && (lower === root.toLowerCase() || lower.startsWith(root.toLowerCase() + sep)))
    || BLOCKED_NAMES.test(path.slice(path.lastIndexOf(sep) + 1));
}

export type Guard = { home: string; forbidden: string[] };

/**
 * Follows symlinks one hop at a time and refuses before touching a forbidden target, so a link into the notes vault
 * is never opened (on macOS a background service also hangs on those folders).
 */
export async function safePath(path: string, guard: Guard, hops = 0): Promise<string> {
  if (hops > 20) throw new Error("Too many symlinks");
  const full = resolve(/* turbopackIgnore: true */ path);
  if (isForbidden(full, guard.home, guard.forbidden)) throw new ForbiddenPathError("Skipped a private or secret path");
  const parts = full.split(sep).filter(Boolean);
  let current: string = sep;
  for (let n = 0; n < parts.length; n++) {
    current = join(/* turbopackIgnore: true */ current, parts[n]);
    if (!(await lstat(/* turbopackIgnore: true */ current)).isSymbolicLink()) continue;
    const target = await readlink(/* turbopackIgnore: true */ current);
    const next = isAbsolute(target) ? target : resolve(/* turbopackIgnore: true */ current, "..", target);
    return safePath(join(/* turbopackIgnore: true */ next, ...parts.slice(n + 1)), guard, hops + 1);
  }
  return full;
}

export async function safeRead(path: string, guard: Guard, maxBytes = 512 * 1024): Promise<string> {
  const handle = await open(/* turbopackIgnore: true */ await safePath(path, guard), "r");
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("Not a file");
    if (info.size > maxBytes) throw new Error("File is too large to read");
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

export const isMissing = (e: unknown) => ["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException)?.code ?? "");
export const timeOf = (v: unknown): number | null => {
  const t = typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};
