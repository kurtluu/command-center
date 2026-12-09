import { loadConfig } from "./config.ts";

// Current conditions + today's high/low from Open-Meteo, which needs no account or API key: one less secret on
// the mini. The place name goes through their geocoder once and the coordinates are kept for the process, so a
// refresh costs one request. Results are cached for `refreshMin` (default 30) so polling pages don't hammer it.

export type Weather =
  | { state: "off" }
  | { state: "error"; message: string }
  | {
      state: "ok";
      label: string; // "San Francisco, California, US"
      temp: number;
      feels: number;
      code: number; // WMO weather code
      isDay: boolean;
      hi: number;
      lo: number;
      pop: number | null; // today's max precipitation probability, %
      unit: "F" | "C";
      fetchedAt: number;
    };

let geo: { place: string; lat: number; lon: number; label: string } | null = null;
let cached: { key: string; at: number; data: Weather } | null = null;

export async function getWeather(): Promise<Weather> {
  const cfg = loadConfig().weather;
  const place = cfg?.location?.trim();
  if (!place) return { state: "off" };
  const unit = cfg?.unit === "celsius" ? "celsius" : "fahrenheit";
  const ttl = (cfg?.refreshMin ?? 30) * 60_000;
  const key = `${place}|${unit}`;
  if (cached && cached.key === key && Date.now() - cached.at < ttl) return cached.data;

  let data: Weather;
  try {
    if (!geo || geo.place !== place) {
      const g = await getJson(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name=${encodeURIComponent(place)}`);
      const hit = g.results?.[0];
      if (!hit) throw new Error(`no place called "${place}"`);
      geo = { place, lat: hit.latitude, lon: hit.longitude, label: [hit.name, hit.admin1, hit.country_code].filter(Boolean).join(", ") };
    }
    const j = await getJson(
      "https://api.open-meteo.com/v1/forecast" +
        `?latitude=${geo.lat}&longitude=${geo.lon}` +
        "&current=temperature_2m,apparent_temperature,weather_code,is_day" +
        "&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
        `&timezone=auto&forecast_days=1&temperature_unit=${unit}`,
    );
    const cur = j.current ?? {};
    const day = j.daily ?? {};
    data = {
      state: "ok",
      label: geo.label,
      temp: Math.round(cur.temperature_2m),
      feels: Math.round(cur.apparent_temperature),
      code: cur.weather_code,
      isDay: cur.is_day !== 0,
      hi: Math.round(day.temperature_2m_max?.[0]),
      lo: Math.round(day.temperature_2m_min?.[0]),
      pop: day.precipitation_probability_max?.[0] ?? null,
      unit: unit === "celsius" ? "C" : "F",
      fetchedAt: Date.now(),
    };
  } catch (e) {
    // Keep showing the last good reading rather than an error, as long as it's from the same place.
    if (cached?.key === key && cached.data.state === "ok") return cached.data;
    data = { state: "error", message: (e as Error).message };
  }
  cached = { key, at: Date.now(), data };
  return data;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  return res.json();
}
