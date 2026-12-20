import { randomUUID } from "node:crypto";

export const EMMY_DISPATCH_CONFIRMATION = "Sent to Emmy — results come back via Emmy.";
export const LINUS_DISPATCH_CONFIRMATION = "Sent to Linus — results come back via Linus.";
export const AUTO_DISPATCH_CONFIRMATION = "Sent to Linus (Auto) — Linus will pick the agent.";

const DISPATCH_CONFIRMATIONS = new Set([EMMY_DISPATCH_CONFIRMATION, LINUS_DISPATCH_CONFIRMATION, AUTO_DISPATCH_CONFIRMATION]);

export function displayDispatchResult(result: string): string {
  if (result === EMMY_DISPATCH_CONFIRMATION || result.startsWith(EMMY_DISPATCH_CONFIRMATION + "\n")) {
    return LINUS_DISPATCH_CONFIRMATION + result.slice(EMMY_DISPATCH_CONFIRMATION.length);
  }
  return result.replace(/^Run failed: (Emmy (?:isn't configured:|webhook returned HTTP)|Couldn't reach the Emmy webhook\.)/, msg => msg.replace("Emmy", "Linus"));
}

const cardMarkerPrefix = (id: string) => `Card: ccpr${id.replaceAll("-", "").toLowerCase()}`;

export const newEmmyPrMarker = (id: string) => cardMarkerPrefix(id) + randomUUID().replaceAll("-", "");

export function emmyPrMarker(id: string, result: string): string | null {
  const prefix = cardMarkerPrefix(id);
  const lines = result.split(/\r?\n/);
  if (DISPATCH_CONFIRMATIONS.has(lines[0])) {
    const marker = lines[1]?.trim();
    return marker && marker.startsWith(prefix) && /^[a-f0-9]{32}$/.test(marker.slice(prefix.length)) ? marker : null;
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (line.startsWith(prefix) && /^[a-f0-9]{32}$/.test(line.slice(prefix.length))) return line;
  }
  return null;
}
