import { randomUUID } from "node:crypto";

export const EMMY_DISPATCH_CONFIRMATION = "Sent to Emmy — results come back via Emmy.";
export const LINUS_DISPATCH_CONFIRMATION = "Sent to Linus — results come back via Linus.";

export function displayDispatchResult(result: string): string {
  if (result === EMMY_DISPATCH_CONFIRMATION || result.startsWith(EMMY_DISPATCH_CONFIRMATION + "\n")) {
    return LINUS_DISPATCH_CONFIRMATION + result.slice(EMMY_DISPATCH_CONFIRMATION.length);
  }
  return result.replace(/^Run failed: (Emmy (?:isn't configured:|webhook returned HTTP)|Couldn't reach the Emmy webhook\.)/, msg => msg.replace("Emmy", "Linus"));
}

const cardMarkerPrefix = (id: string) => `Card: ccpr${id.replaceAll("-", "").toLowerCase()}`;

export const newEmmyPrMarker = (id: string) => cardMarkerPrefix(id) + randomUUID().replaceAll("-", "");

export function emmyPrMarker(id: string, result: string): string | null {
  const [confirmation, marker] = result.split("\n");
  if ((confirmation !== LINUS_DISPATCH_CONFIRMATION && confirmation !== EMMY_DISPATCH_CONFIRMATION) || !marker) return null;
  const prefix = cardMarkerPrefix(id);
  return marker.startsWith(prefix) && /^[a-f0-9]{32}$/.test(marker.slice(prefix.length)) ? marker : null;
}
