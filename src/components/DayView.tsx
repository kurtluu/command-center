"use client";
import { Fragment, useEffect, useMemo, useState } from "react";
import type { DayBlock, DayData, DayRow } from "@/lib/day";
import { Bullet, DayStrip } from "./charts";
import { clock, fmt, hm, shiftDays, STATUS_STYLE, timeOf } from "./format";
import { SyncPill, usePolled, useTheme, useUrlParam, ViewSwitch } from "./shell";
import { TimeRingCard } from "./TimeRingCard";
import { TooltipProvider, useTip } from "./tooltip";
import { TopRow } from "./widgets";
import { useWins, WinsLog } from "./WinsLog";

type DayDashboardData = DayData & { applicationCount: number | null };

export default function DayView() {
  return <TooltipProvider><Inner /></TooltipProvider>;
}

function Inner() {
  const [date, setDate] = useUrlParam("date");
  const { data, error } = usePolled<DayDashboardData>(`/api/day${date ? `?date=${date}` : ""}`);
  const [theme, toggleTheme] = useTheme();
  const weekHref = !data || data.day.isToday ? "/" : `/?week=${data.day.weekStart}`;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!data || (e.target as HTMLElement).closest("input, textarea") || e.metaKey || e.ctrlKey) return;
      if (e.key === "ArrowLeft") setDate(shiftDays(data.day.date, -1));
      if (e.key === "ArrowRight") setDate(shiftDays(data.day.date, 1));
      if (e.key === "b") window.location.href = "/board";
      if (e.key === "t") setDate(null);
      if (e.key === "w") window.location.href = weekHref;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [data, setDate, weekHref]);

  if (!data) return <div className="skeleton">{error ? `Couldn't load: ${error}` : "Loading your day…"}</div>;
  const d = data.day;
  return (
    <div className="wrap">
      <header className="top">
        <h1>Command Center</h1>
        <ViewSwitch view="day" weekHref={weekHref} dayHref={date ? `/day?date=${date}` : "/day"} />
        <span className="meta">{d.weekdayName}, {d.label}{d.isToday ? " · today" : ""}</span>
        <span className="weeknav">
          <button className="ghost" onClick={() => setDate(shiftDays(d.date, -1))} title="Previous day (←)">←</button>
          <button className="ghost" onClick={() => setDate(null)} disabled={d.isToday} title="Today (t)">Today</button>
          <button className="ghost" onClick={() => setDate(shiftDays(d.date, 1))} title="Next day (→)">→</button>
        </span>
        <span className="spacer" />
        <SyncPill error={error} source={data.source} fetchedAt={data.fetchedAt} />
        <button className="ghost" onClick={toggleTheme}>{theme === "dark" ? "Light" : "Dark"} mode</button>
      </header>
      <Body data={data} />
      <div className="foot">Time comes from your calendar · applications come from the Apps sheet · rules live in config/command-center.json</div>
    </div>
  );
}

function Body({ data }: { data: DayDashboardData }) {
  const d = data.day, s = data.summary, tz = data.tz;
  const wins = useWins(d.date, d.weekStart);
  const byId = useMemo(() => Object.fromEntries(data.rows.flatMap(r => [r, ...(r.children || [])]).map(r => [r.id, r])), [data.rows]);
  const hero = byId[data.heroId];
  const plannedTotal = data.rows.filter(r => r.id !== "unaccounted").reduce((a, r) => a + r.planned, 0);
  const night = data.lastNight;
  const bedDelta = night ? night.bed - data.sleep.plannedBed : 0;
  const gapHours = data.gaps.reduce((a, g) => a + (g.e - g.s) / 60, 0);

  return (
    <div className="grid">
      {data.source === "fixture" && (
        <div className="banner">Showing a saved export of your calendar (Sep 28 – Dec 6). Connect Google to go live: run <code>npm run google-auth</code> and set <code>GOOGLE_TOKEN_PATH</code>. See SETUP.md.</div>
      )}

      <TopRow />

      <section className="card span-8">
        <div className="hero-top">
          <div>
            {d.isFuture ? (
              <>
                <div className="hero-label">Planned for {d.weekdayName}, {d.label}</div>
                <div className="hero-fig">{fmt(plannedTotal)}h<small>on the calendar</small></div>
                <div className="delta">Needs below are this week&apos;s remaining targets spread over its last {d.daysLeft} day{d.daysLeft === 1 ? "" : "s"}.</div>
              </>
            ) : (
              <>
                <div className="hero-label">{d.isToday ? "Today so far" : `${d.weekdayName}, ${d.label}`} · logged on your calendar</div>
                <div className="hero-fig">{fmt(s.logged)}h<small>of {fmt(s.elapsed)}h</small></div>
                <div className="delta">{s.unlogged > 0.05 ? `${fmt(s.unlogged)}h unlogged` : "Every minute accounted for"}{data.gaps.length ? ` · ${data.gaps.length} gap${data.gaps.length === 1 ? "" : "s"} of 15+ min` : ""}{d.isToday && plannedTotal > 0 ? ` · ${fmt(plannedTotal)}h still planned` : ""}</div>
              </>
            )}
          </div>
          <div className="tiles">
            {hero && <Tile l={`${hero.name} ${d.isFuture ? "planned" : "today"}`} v={`${fmt(d.isFuture ? hero.planned : hero.actual)}h`}
              d={hero.need === null ? "no target" : hero.need <= 0.05 ? "week target already met" : `${fmt(hero.need)}h needed to stay on pace`} />}
            {!d.isFuture && <Tile l="Distractions" v={`${fmt(s.distraction)}h`} d={s.doomscroll > 0 ? `${fmt(s.doomscroll)}h of it doomscrolling` : "no doomscrolling"} />}
            {night ? <Tile l="Last night" v={`${fmt(night.hours)}h`} d={`bed ${clock(night.bed)} · ${Math.abs(bedDelta) < 10 ? "on plan" : `${hm(Math.abs(bedDelta) / 60)} ${bedDelta > 0 ? "late" : "early"}`}`} />
              : <Tile l="Last night" v="—" d={d.isFuture ? "not slept yet" : "no Sleep event"} muted />}
            <Tile l="Applications" v={String(data.applicationCount ?? "—")} d={data.applicationCount === null ? "Apps sheet unavailable" : d.isToday ? "applied today" : "applied that day"} muted={data.applicationCount === null} />
            <Tile l="Wins" v={String(wins.data?.dayCount ?? "—")} d={wins.data ? `${wins.data.weekCount} this week · ${wins.data.monthCount} this month` : "Wins log"} href="#wins" />
          </div>
        </div>
        <DayTable rows={data.rows} data={data} />
      </section>

      <section className="card span-4">
        {d.isToday && (
          <>
            <h2>Rest of today</h2>
            <p className="sub">From your calendar</p>
            {data.restOfDay.length === 0 ? <p className="sub">Nothing else scheduled.</p> : (
              <ul className="next">
                {data.restOfDay.map((n, i) => (
                  <li key={i}>
                    <div className="bar-left" style={{ background: n.color }} />
                    <div className="when"><b>{timeOf(n.start, tz)}</b>{hm((n.end - n.start) / 3_600_000)}</div>
                    <div><div className="t">{n.title}</div><div className="s">{n.cat}</div></div>
                  </li>
                ))}
              </ul>
            )}
            <div style={{ height: 18 }} />
          </>
        )}
        <h2>Unlogged gaps</h2>
        <p className="sub">{d.isFuture ? "Shows up once the day starts" : data.gaps.length ? `${hm(gapHours)} not on your calendar · add them while you remember` : "Nothing missing. Every stretch of 15+ min is logged."}</p>
        {data.gaps.length > 0 && (
          <ul className="gaps">
            {data.gaps.map((g, i) => (
              <li key={i}><span className="when">{clock(g.s)} – {clock(g.e)}</span><span>{hm((g.e - g.s) / 60)}</span></li>
            ))}
          </ul>
        )}
      </section>

      <WinsLog key={d.date} view="day" date={d.date} week={d.weekStart} state={wins} />
      <div className="section-label">The day, in your colors <span className={`tag ${data.source === "google" ? "live" : ""}`}>{data.source === "google" ? "live · calendar" : "sample"}</span></div>
      <section className="card span-12">
        <h2>{d.weekdayName}, {d.label}</h2>
        <p className="sub">Midnight to midnight. Solid = logged, faded = still planned, hatched = unlogged. Hover any block.</p>
        <DayStrip blocks={data.blocks} gaps={data.gaps} minutes={d.minutes} nowMin={d.nowMin} categoryNames={data.categoryNames} />
        <Agenda blocks={data.blocks} gaps={data.gaps} nowMin={d.nowMin} categoryNames={data.categoryNames} />
      </section>
      <TimeRingCard key={`time-ring-${d.date}`} view="day" rows={data.rows} label={`${d.weekdayName}, ${d.label} · time breakdown`} />
    </div>
  );
}

function Tile({ l, v, d, muted, href }: { l: string; v: string; d: string; muted?: boolean; href?: string }) {
  const content = <><div className="l">{l}</div><div className="v" style={muted ? { color: "var(--ink-3)" } : undefined}>{v}</div><div className="d">{d}</div></>;
  return href ? <a className="tile wins-tile" href={href}>{content}</a> : <div className="tile">{content}</div>;
}

function DayTable({ rows, data }: { rows: DayRow[]; data: DayData }) {
  const tip = useTip();
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const d = data.day;
  const usualLabel = `usual ${d.weekdayName}${d.isToday ? " by now" : ""}`;
  const line = (r: DayRow, child: boolean) => {
    const open = !closed[r.id];
    const shown = d.isFuture ? r.planned : r.actual;
    const needTxt = r.need === null ? "no target" : r.weekTarget === 0 ? "aim 0" : r.need <= 0.05 ? (r.kind === "goal" ? "week met" : "week used") : `${r.kind === "limit" ? "≤ " : ""}${fmt(r.need)}`;
    const diff = r.usual === null ? null : shown - r.usual;
    const scaleMax = Math.max((r.need || 0) * 1.5, r.actual + r.planned, r.usual || 0, 0.5) * 1.1;
    return (
      <tr key={r.id} className={`${child ? "child" : ""} ${r.children ? `toggle ${open ? "open" : ""}` : ""}`}
        onClick={r.children ? () => setClosed(c => ({ ...c, [r.id]: open })) : undefined}>
        <td className="name">
          {!child && <span className="caret">{r.children ? "▶" : ""}</span>}
          <span className="sw" style={{ background: r.color, opacity: child ? 0.55 : 1 }} />{r.name}
        </td>
        <td className="barcell hide-sm" {...tip(<><b>{r.name}</b><br />{fmt(r.actual)}h logged{r.planned > 0 ? ` · ${fmt(r.planned)}h still planned` : ""}
          {r.need !== null && r.weekTarget ? <><br /><span className="k">{r.kind === "goal" ? "needed today" : "today's share"}: {fmt(r.need)}h = ({fmt(r.weekTarget)}h week {r.kind === "goal" ? "target" : "limit"} − done before today) ÷ {d.daysLeft} day{d.daysLeft === 1 ? "" : "s"} left</span></> : null}
          {r.usual !== null ? <><br /><span className="k">{usualLabel}: {fmt(r.usual)}h (last 4 weeks)</span></> : null}</>)}>
          <Bullet row={{ target: r.need && r.need > 0.05 ? r.need : null, actual: r.actual, planned: r.planned, kind: r.kind, color: r.color, children: r.children }}
            elapsed={1} showPace={false} scaleMax={scaleMax} />
        </td>
        <td className="num">{fmt(shown)} <span>/ {needTxt}</span></td>
        <td className="status">{r.status && <><i style={{ background: STATUS_STYLE[r.status.level].c }}>{STATUS_STYLE[r.status.level].i}</i>{r.status.label}</>}</td>
        <td className="num usual hide-sm">{diff === null ? "" : Math.abs(diff) < 0.1 ? <span>≈ usual</span> : <>{diff > 0 ? "+" : "−"}{fmt(Math.abs(diff))}h</>}</td>
      </tr>
    );
  };
  return (
    <table className="cats">
      <thead><tr><th>Category</th><th className="hide-sm">{d.isFuture ? "Planned vs. what the day needs" : "Today vs. what it needs to stay on pace"}</th><th className="r">{d.isFuture ? "Planned / need" : "Hours / need"}</th><th>Status</th><th className="r hide-sm" title={`Compared with your ${usualLabel} (average of the last 4 weeks)`}>vs. usual</th></tr></thead>
      <tbody>
        {rows.map(r => (
          <Fragment key={r.id}>
            {line(r, false)}
            {r.children && !closed[r.id] && r.children.map(c => line(c, true))}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}

/** The day as a list: blocks in order (the part split at "now" shown as one, marked "now"), with unlogged gaps between. */
function Agenda({ blocks, gaps, nowMin, categoryNames }: { blocks: DayBlock[]; gaps: { s: number; e: number }[]; nowMin: number | null; categoryNames: Record<string, string> }) {
  const merged: (DayBlock & { now: boolean })[] = [];
  for (const b of blocks) {
    const prev = merged[merged.length - 1];
    if (prev && nowMin !== null && prev.e === nowMin && b.s === nowMin && prev.title === b.title && prev.cat === b.cat) { prev.e = b.e; prev.now = true; prev.planned = false; }
    else merged.push({ ...b, now: false });
  }
  const items = [
    ...merged.map(b => ({ kind: "block" as const, s: b.s, b })),
    ...gaps.map(g => ({ kind: "gap" as const, s: g.s, g })),
  ].sort((a, b) => a.s - b.s);
  if (!items.length) return <p className="sub" style={{ marginTop: 14 }}>Nothing on the calendar for this day.</p>;
  return (
    <ul className="agenda">
      {items.map((it, i) => it.kind === "gap" ? (
        <li key={i} className="gap"><span className="when">{clock(it.g.s)}</span><span className="bar-left" /><span><span className="t">Unlogged</span><span className="s"> · {hm((it.g.e - it.g.s) / 60)}</span></span></li>
      ) : (
        <li key={i} className={it.b.planned ? "planned" : ""}>
          <span className="when">{clock(it.b.s)}</span>
          <span className="bar-left" style={{ background: it.b.color }} />
          <span>
            <span className="t">{it.b.title}</span>
            <span className="s"> · {categoryNames[it.b.cat] || it.b.cat} · {hm((it.b.e - it.b.s) / 60)}{it.b.now && nowMin !== null ? " · now" : it.b.planned ? " · planned" : ""}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
