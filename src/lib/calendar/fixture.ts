import { readFileSync } from "node:fs";
import type { CalEvent } from "../types.ts";

type RawEvent = {
  id: string; summary?: string; colorId?: string; status?: string; eventType?: string;
  start: { dateTime?: string; date?: string }; end: { dateTime?: string; date?: string };
};

/** Converts Google Calendar API event resources into CalEvents (timed, non-cancelled events only). */
export function fromGoogle(raw: RawEvent[]): CalEvent[] {
  const out: CalEvent[] = [];
  for (const e of raw) {
    if (e.status === "cancelled" || !e.start?.dateTime || !e.end?.dateTime) continue;
    if (e.eventType && !["default", "DEFAULT", "focusTime", "FOCUS_TIME", "outOfOffice", "OUT_OF_OFFICE", "fromGmail", "FROM_GMAIL"].includes(e.eventType)) continue;
    out.push({
      id: e.id, title: e.summary || "(no title)", colorId: e.colorId || null,
      start: Date.parse(e.start.dateTime), end: Date.parse(e.end.dateTime),
    });
  }
  return out;
}

/** Local file of exported events, for development without Google credentials. */
export function loadFixtureEvents(path: string): CalEvent[] {
  return fromGoogle(JSON.parse(readFileSync(/* turbopackIgnore: true */ path, "utf8")));
}
