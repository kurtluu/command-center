"use client";
import { useState } from "react";
import type { SkillButton } from "@/lib/types";
import type { Wake, WakeDay } from "@/lib/wake";
import type { Weather } from "@/lib/weather";
import { usePolled } from "./shell";

// The top row on both pages: weather, the wake-up streak and the skill launcher.

export function TopRow() {
  const { data: wake } = usePolled<Wake>("/api/wake");
  const showWake = !!wake && wake.state !== "off";
  return (
    <>
      <WeatherCard />
      {showWake && <WakeCard wake={wake} />}
      <SkillLauncher span={showWake ? 6 : 9} />
    </>
  );
}

/** "09:45" → "9:45" (the card is about mornings, so no AM/PM). */
const hm = (t: string | null) => (t ? t.replace(/^0/, "") : "—");

function WakeCard({ wake }: { wake: Wake }) {
  if (wake.state === "error") {
    return <section className="card span-3"><h2>Wake-up streak</h2><p className="sub">Unavailable · {wake.message}</p></section>;
  }
  if (wake.state !== "ok") return null;
  const t = wake.today;
  const status = !wake.started ? `Starts ${wake.startDate.slice(5).replace("-", "/")}`
    : t.result === "hit" ? `Started ${hm(t.started ?? null)} ✓`
    : t.result === "miss" ? (t.started ? `Started ${hm(t.started)}: missed` : "No morning brief: missed")
    : wake.dontMissTwice ? "Never miss twice: run /morning-brief"
    : t.woke ? `Woke ${hm(t.woke)} · run /morning-brief` : "Waiting on /morning-brief";
  const lag = t.lag != null ? `Wake lag ${t.lag} min` : null;
  const atMax = wake.level >= wake.maxLevel;
  return (
    <section className="card span-3 wake">
      <h2>Wake-up streak <span className="wake-level">Lv {wake.level}/{wake.maxLevel}</span></h2>
      <div className="wake-now">
        <div className="wake-fig">{wake.streak}<small>day{wake.streak === 1 ? "" : "s"}</small></div>
        <div className="wake-meta">
          <div>Target <b>{hm(wake.target)}</b></div>
          <div className={`wake-status ${t.result}`}>{status}</div>
          {lag && <div className="wake-lag">{lag}</div>}
          {wake.started && <div className={`wake-game ${wake.gamingUnlocked ? "on" : ""}`}>🎮 {wake.gamingUnlocked ? "Gaming unlocked" : t.result === "pending" ? "Gaming: hit the target" : "Gaming locked"}</div>}
        </div>
      </div>
      <div className="wake-week" title={atMax ? "Max level" : `${wake.weekNeeded}+ hits this week (start the day by the target) moves it 15 min earlier next Monday`}>
        {Array.from({ length: wake.weekNeeded }, (_, i) => <i key={i} className={i < wake.weekHits ? "on" : ""} />)}
        <span>{atMax ? "max level" : `${Math.min(wake.weekHits, wake.weekNeeded)}/${wake.weekNeeded} this week to level up`}</span>
      </div>
      <div className="wake-grid">{wake.days.map(d => <span key={d.date} className={d.result} title={dayTitle(d)} />)}</div>
      <div className="wake-foot">Best {wake.bestStreak} · last 14 days</div>
    </section>
  );
}

function dayTitle(d: WakeDay): string {
  const when = d.date.slice(5).replace("-", "/");
  const woke = d.woke ? ` · woke ${hm(d.woke)}` : "";
  const lag = d.lag != null ? ` · wake lag ${d.lag} min` : "";
  if (d.result === "pending") return `${when} · target ${hm(d.target)}${woke} · waiting on /morning-brief`;
  if (d.result === "none") return `${when} · before the streak started`;
  if (d.result === "baseline") return `${when}${woke} (baseline)`;
  return `${when} · started ${d.started ? hm(d.started) : "— (no morning brief)"}${d.target ? ` · target ${hm(d.target)}` : ""}${woke}${lag} · ${d.result}`;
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
function SkillLauncher({ span }: { span: 6 | 9 }) {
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
    <section className={`card span-${span}`}>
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
