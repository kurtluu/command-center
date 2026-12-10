"use client";
import { useCallback, useEffect, useState } from "react";
import type { SkillRun } from "@/lib/skill-runs";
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
 * The skill buttons. A button with `run: true` in config runs the skill on the server with Claude Code headless and
 * shows the result below; the others copy their slash command to paste into Claude Code. Alt-click always copies.
 */
function SkillLauncher({ span }: { span: 6 | 9 }) {
  const { data: skills } = usePolled<SkillButton[]>("/api/skills");
  const [copied, setCopied] = useState<string | null>(null);
  const [runs, setRuns] = useState<SkillRun[]>([]);
  const [open, setOpen] = useState<string | null>(null); // whose result is showing
  const [err, setErr] = useState<string | null>(null);
  const [, tick] = useState(0);
  const hasRunnable = !!skills?.some(s => s.run);
  const anyRunning = runs.some(r => r.state === "running");

  const loadRuns = useCallback(async () => {
    try {
      const res = await fetch("/api/skills/run", { cache: "no-store" });
      if (res.ok) setRuns(await res.json());
    } catch { /* keep the last state */ }
  }, []);
  useEffect(() => {
    if (!hasRunnable) return;
    let alive = true;
    fetch("/api/skills/run", { cache: "no-store" })
      .then(res => (res.ok ? res.json() : null))
      .then(json => { if (alive && json) setRuns(json); })
      .catch(() => {});
    return () => { alive = false; };
  }, [hasRunnable]);
  // Poll fast only while something runs, and tick the elapsed timer.
  useEffect(() => {
    if (!anyRunning) return;
    const id = setInterval(() => { void loadRuns(); tick(x => x + 1); }, 3000);
    return () => clearInterval(id);
  }, [anyRunning, loadRuns]);

  if (skills && skills.length === 0) return null;

  const copy = async (s: SkillButton) => {
    const cmd = `/${s.name}${s.args ? " " : ""}`;
    const ok = await copyText(cmd);
    setCopied(ok ? s.name : null);
    setTimeout(() => setCopied(c => (c === s.name ? null : c)), 1800);
  };

  const run = async (s: SkillButton) => {
    setErr(null);
    const res = await fetch("/api/skills/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: s.name }) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) { setErr(json.error || res.statusText); return; }
    setOpen(s.name);
    await loadRuns();
  };

  const byName = new Map(runs.map(r => [r.name, r]));
  const shown = open ? byName.get(open) : undefined;

  return (
    <section className={`card span-${span}`}>
      <h2>Run a skill</h2>
      <p className="sub">{hasRunnable ? "▶ runs on the mini and shows the result here · the rest copy the slash command (alt-click copies any)" : "Click to copy the slash command, then paste it into Claude Code."}</p>
      <div className="launcher">
        {(skills ?? []).map(s => {
          const r = s.run ? byName.get(s.name) : undefined;
          const running = r?.state === "running";
          const label = copied === s.name ? "Copied ✓" : running ? `Running ${elapsed(r!.started)}` : s.label ?? s.name;
          const cls = ["skill", s.run ? "runnable" : "", running ? "running" : "", copied === s.name ? "done" : "", r && !running && open === s.name ? "open" : ""].join(" ");
          return (
            <button key={s.name} className={cls}
              onClick={e => (e.altKey || !s.run ? copy(s) : running ? setOpen(s.name) : run(s))}
              title={`${s.hint ? `${s.hint} · ` : ""}${s.run ? `runs /${s.name} on the mini${s.args ? "" : ""} (alt-click copies)` : `copies /${s.name}${s.args ? " …" : ""}`}`}>
              {s.run && !running && copied !== s.name ? "▶ " : ""}{label}
            </button>
          );
        })}
      </div>
      {err && <p className="skill-err">{err}</p>}
      {runs.length > 0 && (
        <div className="skill-runs">
          {runs.filter(r => r.state !== "running" && r.name !== open).sort((a, b) => b.started - a.started).slice(0, 4).map(r => (
            <button key={r.name} className={`skill-chip ${r.state}`} onClick={() => setOpen(r.name)}>
              {r.state === "failed" ? "✗" : "✓"} {r.name} · {ago(r.finished ?? r.started)}
            </button>
          ))}
        </div>
      )}
      {shown && (
        <div className={`skill-result ${shown.state}`}>
          <div className="skill-result-head">
            <b>/{shown.name}</b>
            <span>{shown.state === "running" ? `running · ${elapsed(shown.started)}` : `${shown.state === "failed" ? "failed" : "done"} ${ago(shown.finished ?? shown.started)} · took ${elapsed(shown.started, shown.finished)}`}</span>
            <button className="skill-x" onClick={() => setOpen(null)} aria-label="Close">×</button>
          </div>
          {shown.state === "running"
            ? <p className="sub">Claude Code is working on it. The result shows here when it finishes (usually 1–3 min).</p>
            : <div className="skill-text">{shown.text}</div>}
        </div>
      )}
    </section>
  );
}

/** "1:05" since a start (or between two times). */
function elapsed(from: number, to = Date.now()): string {
  const s = Math.max(0, Math.round((to - from) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function ago(t: number): string {
  const m = Math.round((Date.now() - t) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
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
