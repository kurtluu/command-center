import { execFile } from "node:child_process";

// Sends an iMessage through the Messages app on this Mac (AppleScript). The handle and text are passed as
// arguments to the script's run handler, never pasted into the script source, so no text can break out of it.
//
// The first send from a background service makes macOS ask "node wants to control Messages" on this Mac's
// screen. Allow it once (System Settings → Privacy & Security → Automation lists it afterwards).
const SCRIPT = `on run argv
  set theHandle to item 1 of argv
  set theText to item 2 of argv
  tell application "Messages"
    set theService to first account whose service type = iMessage
    send theText to participant theHandle of theService
  end tell
end run`;

export function sendIMessage(to: string, text: string, timeoutMs = 30_000): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("/usr/bin/osascript", ["-e", SCRIPT, to, text], { timeout: timeoutMs }, (err, _out, stderr) => {
      if (!err) return resolve();
      const msg = String(stderr || err.message).trim();
      // -1743: the Automation permission was denied; a timeout usually means the permission prompt is still open.
      if (/-1743|not allowed|Not authorized/i.test(msg)) reject(new Error(`macOS blocked control of Messages. Allow it in System Settings → Privacy & Security → Automation. (${msg})`));
      else if (err.killed) reject(new Error("Messages didn't answer in time. Is a permission prompt waiting on this Mac's screen?"));
      else reject(new Error(msg));
    });
  });
}

/** "+15551234567" → "+1•••••4567", "me@icloud.com" → "m•••@icloud.com": enough to recognize, not to copy. */
export function maskHandle(to: string): string {
  if (!to) return "";
  if (to.includes("@")) { const [u, d] = to.split("@"); return `${u[0]}•••@${d}`; }
  return to.length <= 4 ? "••••" : `${to.slice(0, 2)}${"•".repeat(Math.max(0, to.length - 6))}${to.slice(-4)}`;
}
