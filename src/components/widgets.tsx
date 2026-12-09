"use client";
import { useState } from "react";
import type { SkillButton } from "@/lib/types";
import type { Weather } from "@/lib/weather";
import { usePolled } from "./shell";

// The top row on both pages: weather and the skill launcher. Ported from an older Obsidian command center plugin.

export function TopRow() {
  return (
    <>
      <WeatherCard />
      <SkillLauncher />
    </>
  );
}

/** WMO weather codes, what Open-Meteo returns in `weather_code`. Day/night only changes the glyph. */
const WMO: Record<number, [string, string, string]> = {
  0: ["Clear", "☀️", "🌙"], 1: ["Mainly clear", "🌤️", "🌙"], 2: ["Partly cloudy", "⛅", "☁️"], 3: ["Overcast", "☁️", "☁️"],
  45: ["Fog", "🌫️", "🌫️"], 48: ["Rime fog", "🌫️", "🌫️"],
  51: ["Light drizzle", "🌦️", "🌦️"], 53: ["Drizzle", "🌦️", "🌦️"], 55: ["Heavy drizzle", "🌦️", "🌦️"],
  56: ["Freezing drizzle", "🌧️", "🌧️"], 57: ["Freezing drizzle", "🌧️", "🌧️"],
  61: ["Light rain", "🌦️", "🌦️"], 63: ["Rain", "🌧️", "🌧️"], 65: ["Heavy rain", "🌧️", "🌧️"],
  66: ["Freezing rain", "🌧️", "🌧️"], 67: ["Freezing rain", "🌧️", "🌧️"],
  71: ["Light snow", "🌨️", "🌨️"], 73: ["Snow", "🌨️", "🌨️"], 75: ["Heavy snow", "❄️", "❄️"], 77: ["Snow grains", "🌨️", "🌨️"],
  80: ["Light showers", "🌦️", "🌦️"], 81: ["Showers", "🌧️", "🌧️"], 82: ["Heavy showers", "⛈️", "⛈️"],
  85: ["Snow showers", "🌨️", "🌨️"], 86: ["Snow showers", "❄️", "❄️"],
  95: ["Thunderstorm", "⛈️", "⛈️"], 96: ["Thunderstorm, hail", "⛈️", "⛈️"], 99: ["Thunderstorm, hail", "⛈️", "⛈️"],
};

function WeatherCard() {
  const { data: wx, error } = usePolled<Weather>("/api/weather");
  if (wx?.state === "off") return null;
  return (
    <section className="card span-3 wx">
      <h2>Weather {wx?.state === "ok" && <span className="wx-place">{wx.label}</span>}</h2>
      {!wx ? <p className="sub">{error ? `Weather unavailable · ${error}` : "Loading…"}</p>
        : wx.state === "error" ? <p className="sub">Weather unavailable · {wx.message}</p>
        : <WeatherBody wx={wx} />}
    </section>
  );
}

function WeatherBody({ wx }: { wx: Extract<Weather, { state: "ok" }> }) {
  const [text, day, night] = WMO[wx.code] ?? ["—", "•", "•"];
  return (
    <div className="wx-now">
      <span className="wx-icon" aria-hidden>{wx.isDay ? day : night}</span>
      <div>
        <div className="wx-temp">{wx.temp}°<small>{wx.unit}</small></div>
        <div className="wx-cond">{text}</div>
      </div>
      <div className="wx-meta">
        <div>H {wx.hi}° · L {wx.lo}°</div>
        {/* Only worth a line when it changes what you'd wear or whether you'd go out. */}
        {Math.abs(wx.feels - wx.temp) >= 3 && <div>Feels {wx.feels}°</div>}
        {wx.pop !== null && wx.pop > 0 && <div className="wx-rain">{wx.pop}% rain</div>}
      </div>
    </div>
  );
}

/**
 * Each button copies its slash command, ready to paste into Claude Code. Running skills on the mini from here
 * (with status and results) is phase 4 in docs/DESIGN.md.
 */
function SkillLauncher() {
  const { data: skills } = usePolled<SkillButton[]>("/api/skills");
  const [copied, setCopied] = useState<string | null>(null);
  if (skills && skills.length === 0) return null;

  const copy = async (s: SkillButton) => {
    const cmd = `/${s.name}${s.args ? " " : ""}`;
    const ok = await copyText(cmd);
    setCopied(ok ? s.name : null);
    setTimeout(() => setCopied(c => (c === s.name ? null : c)), 1800);
  };

  return (
    <section className="card span-9">
      <h2>Run a skill</h2>
      <p className="sub">Click to copy the slash command, then paste it into Claude Code.</p>
      <div className="launcher">
        {(skills ?? []).map(s => (
          <button key={s.name} className={`skill ${copied === s.name ? "done" : ""}`} onClick={() => copy(s)} title={`${s.hint ? `${s.hint} · ` : ""}copies /${s.name}${s.args ? " …" : ""}`}>
            {copied === s.name ? "Copied ✓" : s.label ?? s.name}
          </button>
        ))}
      </div>
    </section>
  );
}

/** Clipboard API where allowed (HTTPS or localhost), otherwise the old textarea trick. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}
