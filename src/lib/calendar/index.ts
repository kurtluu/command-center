import { googleFetch, hasGoogleCredentials } from "../google/auth.ts";
import type { CalEvent } from "../types.ts";
import { fromGoogle, loadFixtureEvents } from "./fixture.ts";

// One place that answers "give me events between A and B". Live Google Calendar when GOOGLE_TOKEN_PATH is set,
// otherwise the local fixture (CALENDAR_FIXTURE, default fixtures/events.json). Results are cached briefly so a
// page that polls every couple of minutes doesn't hammer the API.

const TTL_MS = 90_000;
const cache = new Map<string, { at: number; events: CalEvent[] }>();
let calendarMeta: { at: number; color: string | null } | null = null;

export type Source = "google" | "fixture";

export function activeSource(): Source {
  if (process.env.CALENDAR_SOURCE === "fixture") return "fixture";
  return hasGoogleCredentials() ? "google" : "fixture";
}

const calendarId = () => encodeURIComponent(process.env.GOOGLE_CALENDAR_ID || "primary");

export async function getEvents(start: number, end: number): Promise<{ events: CalEvent[]; fetchedAt: number }> {
  const key = `${activeSource()}:${start}:${end}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return { events: hit.events, fetchedAt: hit.at };

  let events: CalEvent[];
  if (activeSource() === "fixture") {
    events = loadFixtureEvents(process.env.CALENDAR_FIXTURE || "fixtures/events.json").filter(e => e.end > start && e.start < end);
  } else {
    const raw: unknown[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        timeMin: new Date(start).toISOString(), timeMax: new Date(end).toISOString(),
        singleEvents: "true", orderBy: "startTime", maxResults: "2500",
        fields: "nextPageToken,items(id,summary,colorId,status,eventType,start,end)",
      });
      if (pageToken) params.set("pageToken", pageToken);
      const res = await googleFetch(`https://www.googleapis.com/calendar/v3/calendars/${calendarId()}/events?${params}`);
      if (!res.ok) throw new Error(`Calendar API ${res.status}: ${await res.text()}`);
      const json = (await res.json()) as { items: unknown[]; nextPageToken?: string };
      raw.push(...json.items);
      pageToken = json.nextPageToken;
    } while (pageToken);
    events = fromGoogle(raw as Parameters<typeof fromGoogle>[0]);
  }
  const at = Date.now();
  cache.set(key, { at, events });
  if (cache.size > 20) cache.delete(cache.keys().next().value!);
  return { events, fetchedAt: at };
}

/** The calendar's own color: what Google shows for events with no colorId. */
export async function calendarColor(): Promise<string | null> {
  if (activeSource() !== "google") return null;
  if (calendarMeta && Date.now() - calendarMeta.at < 3_600_000) return calendarMeta.color;
  try {
    const res = await googleFetch(`https://www.googleapis.com/calendar/v3/users/me/calendarList/${calendarId()}?fields=backgroundColor`);
    const json = res.ok ? ((await res.json()) as { backgroundColor?: string }) : {};
    calendarMeta = { at: Date.now(), color: json.backgroundColor || null };
  } catch {
    calendarMeta = { at: Date.now(), color: null };
  }
  return calendarMeta.color;
}
