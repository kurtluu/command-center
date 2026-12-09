export const fmt = (h: number) => (Math.round(h * 10) / 10).toFixed(1);

/** Minutes after local midnight → "1:08 AM". Negative minutes wrap to the previous evening. */
export function clock(min: number): string {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60), mm = String(m % 60).padStart(2, "0");
  return `${h % 12 === 0 ? 12 : h % 12}:${mm} ${h < 12 ? "AM" : "PM"}`;
}

export function timeOf(ms: number, tz: string): string {
  return new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz });
}

export function dayOf(ms: number, now: number, tz: string): string {
  const key = (t: number) => new Date(t).toLocaleDateString("en-CA", { timeZone: tz });
  if (key(ms) === key(now)) return "Today";
  if (key(ms) === key(now + 86_400_000)) return "Tomorrow";
  return new Date(ms).toLocaleDateString("en-US", { weekday: "short", month: "numeric", day: "numeric", timeZone: tz });
}

/** ISO date ± n days ("2026-12-06", 1 → "2026-12-07"). */
export function shiftDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Hours → "1h 25m" / "40m". */
export function hm(h: number): string {
  const total = Math.round(h * 60);
  const hh = Math.floor(total / 60), mm = total % 60;
  return hh ? (mm ? `${hh}h ${mm}m` : `${hh}h`) : `${mm}m`;
}

export const shortMd = (iso: string) => { const [, m, d] = iso.split("-"); return `${Number(m)}/${Number(d)}`; };

export const STATUS_STYLE = {
  good: { c: "var(--good)", i: "✓" },
  warning: { c: "var(--warning)", i: "!" },
  serious: { c: "var(--serious)", i: "▲" },
  critical: { c: "var(--critical)", i: "✕" },
} as const;
