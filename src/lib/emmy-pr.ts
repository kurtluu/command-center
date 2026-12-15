import { randomUUID } from "node:crypto";

export const EMMY_DISPATCH_CONFIRMATION = "Sent to Emmy — results come back via Emmy.";

const cardMarkerPrefix = (id: string) => `Card: ccpr${id.replaceAll("-", "").toLowerCase()}`;

export const newEmmyPrMarker = (id: string) => cardMarkerPrefix(id) + randomUUID().replaceAll("-", "");

export function emmyPrMarker(id: string, result: string): string | null {
  const [confirmation, marker] = result.split("\n");
  if (confirmation !== EMMY_DISPATCH_CONFIRMATION || !marker) return null;
  const prefix = cardMarkerPrefix(id);
  return marker.startsWith(prefix) && /^[a-f0-9]{32}$/.test(marker.slice(prefix.length)) ? marker : null;
}
