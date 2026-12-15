// Time-zone math without dependencies. A "local date" is a {y, m, d} in the configured zone;
// instants are epoch milliseconds. All week math goes through local dates so DST days (23h/25h) stay correct.

export type LocalDate = { y: number; m: number; d: number };

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23",
      year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export function localParts(ms: number, tz: string) {
  const p: Record<string, number> = {};
  for (const part of formatter(tz).formatToParts(new Date(ms))) {
    if (part.type !== "literal") p[part.type] = Number(part.value);
  }
  return { y: p.year, m: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second };
}

/** Offset of the zone from UTC at an instant, in ms (e.g. -8h for PST). */
function offsetMs(ms: number, tz: string): number {
  const p = localParts(ms, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** The instant of a local wall-clock time in the zone. */
export function zonedToUtc(date: LocalDate, tz: string, hour = 0, minute = 0): number {
  const guess = Date.UTC(date.y, date.m - 1, date.d, hour, minute);
  let t = guess - offsetMs(guess, tz);
  const off2 = offsetMs(t, tz);
  if (guess - off2 !== t) t = guess - off2;
  return t;
}

export function localDateOf(ms: number, tz: string): LocalDate {
  const p = localParts(ms, tz);
  return { y: p.y, m: p.m, d: p.d };
}

export function addDays(date: LocalDate, n: number): LocalDate {
  const t = new Date(Date.UTC(date.y, date.m - 1, date.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

/** 0 = Monday … 6 = Sunday */
export function weekdayMon0(date: LocalDate): number {
  return (new Date(Date.UTC(date.y, date.m - 1, date.d)).getUTCDay() + 6) % 7;
}

export function mondayOf(date: LocalDate): LocalDate {
  return addDays(date, -weekdayMon0(date));
}

export function isoDate(date: LocalDate): string {
  return `${date.y}-${String(date.m).padStart(2, "0")}-${String(date.d).padStart(2, "0")}`;
}

export function parseIsoDate(s: string): LocalDate | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null;
}

export function shortDate(date: LocalDate): string {
  return `${date.m}/${date.d}`;
}

export function weekRangeLabel(now: number, tz: string): string {
  const monday = mondayOf(localDateOf(now, tz));
  return `${shortDate(monday)} – ${shortDate(addDays(monday, 6))}`;
}

/** Instants of local midnight for `days` consecutive days starting at `start`, plus the end boundary. */
export function dayBoundaries(start: LocalDate, days: number, tz: string): number[] {
  const out: number[] = [];
  for (let i = 0; i <= days; i++) out.push(zonedToUtc(addDays(start, i), tz));
  return out;
}
