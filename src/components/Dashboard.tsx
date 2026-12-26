"use client";
import { Fragment, useEffect, useMemo, useState } from "react";
import type { Dashboard as Data, Row } from "@/lib/dashboard";
import type { CellPlan } from "@/lib/google/sheets";
import { isoDate, localDateOf } from "@/lib/time";
import { BedtimeChart, Bullet, DurationChart, Sparkline, WeekStrip } from "./charts";
import { DriftAlerts } from "./DriftAlerts";
import { clock, dayOf, fmt, shiftDays, STATUS_STYLE, timeOf } from "./format";
import { SyncPill, usePolled, useTheme, useUrlParam, ViewSwitch } from "./shell";
import { TimeRingCard } from "./TimeRingCard";
import { TooltipProvider, useTip } from "./tooltip";
import { TopRow } from "./widgets";
import { useWins, WinsLog } from "./WinsLog";

const shiftWeek = (iso: string, weeks: number) => shiftDays(iso, 7 * weeks);
type DashboardData = Data & { applicationCount: number | null };

export default function Dashboard() {
  return <TooltipProvider><Inner /></TooltipProvider>;
}

function Inner() {
  const [week, setWeek] = useUrlParam("week");
  const { data, error } = usePolled<DashboardData>(`/api/dashboard?applications=1${week ? `&week=${week}` : ""}`);
  const [theme, toggleTheme] = useTheme();
  // The day link opens today when this is the current week, otherwise that week's Monday.
  const dayHref = !data || data.week.isCurrent ? "/day" : `/day?date=${data.week.start}`;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!data || (e.target as HTMLElement).closest("input, textarea") || e.metaKey || e.ctrlKey) return;
      if (e.key === "ArrowLeft") setWeek(shiftWeek(data.week.start, -1));
      if (e.key === "ArrowRight" && !data.week.isCurrent) setWeek(shiftWeek(data.week.start, 1));
      if (e.key === "b") window.location.href = "/board";
      if (e.key === "t") setWeek(null);
      if (e.key === "d") window.location.href = dayHref;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [data, setWeek, dayHref]);

  if (!data) return <div className="skeleton">{error ? `Couldn't load: ${error}` : "Loading your week…"}</div>;
  return (
    <div className="wrap">
      <header className="top">
        <h1>Command Center</h1>
        <ViewSwitch view="week" weekHref={week ? `/?week=${week}` : "/"} dayHref={dayHref} />
        <span className="meta">{data.week.label}{data.week.isCurrent ? " · this week" : ""}</span>
        <span className="weeknav">
          <button className="ghost" onClick={() => setWeek(shiftWeek(data.week.start, -1))} title="Previous week (←)">←</button>
          <button className="ghost" onClick={() => setWeek(null)} disabled={data.week.isCurrent} title="This week (t)">This week</button>
          <button className="ghost" onClick={() => setWeek(shiftWeek(data.week.start, 1))} disabled={data.week.isCurrent} title="Next week (→)">→</button>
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

function Body({ data }: { data: DashboardData }) {
  const tz = data.tz;
  const winDate = data.week.isCurrent ? isoDate(localDateOf(data.now, tz)) : data.week.start;
  const wins = useWins(winDate, data.week.start);
  const rows = data.rows;
  const byId = useMemo(() => Object.fromEntries(rows.flatMap(r => [r, ...(r.children || [])]).map(r => [r.id, r])), [rows]);
  const heroRow = byId[data.hero.rowId];
  const gaming = byId["gaming"], unacc = byId["unaccounted"];

  // now line on the week strip
  const nowParts = useMemo(() => {
    if (!data.week.isCurrent) return { day: null, min: 0 };
    const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(new Date(data.now));
    const get = (t: string) => p.find(x => x.type === t)?.value || "0";
    return { day: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(get("weekday")), min: Number(get("hour")) * 60 + Number(get("minute")) };
  }, [data.now, data.week.isCurrent, tz]);

  const nights = data.sleep.nights;
  const weekNights = nights.filter(n => n.date >= data.week.start);
  const last = nights[nights.length - 1];
  const last7 = nights.slice(-7);
  const avgBed = last7.length ? last7.reduce((a, n) => a + n.bed, 0) / last7.length : 0;
  const delta = heroRow.actual - data.hero.prev;

  return (
    <div className="grid">
      {data.source === "fixture" && (
        <div className="banner">Showing a saved export of your calendar (Sep 28 – Dec 6). Connect Google to go live: run <code>npm run google-auth</code> and set <code>GOOGLE_TOKEN_PATH</code>. See SETUP.md.</div>
      )}

      <TopRow />

      <section className="card span-8">
        <div className="hero-top">
          <div>
            <div className="hero-label">{heroRow.name} hours {data.week.isCurrent ? "this week" : `· week of ${data.week.label}`}{heroRow.target ? ` · target ${heroRow.target}h` : ""}</div>
            <div className="hero-fig">{fmt(heroRow.actual)}h{heroRow.target ? <small>of {heroRow.target}h</small> : null}</div>
            <div className={`delta ${delta > 0 ? "up" : ""}`}>{delta >= 0 ? "↑" : "↓"} {fmt(Math.abs(delta))}h vs. last week ({fmt(data.hero.prev)}h){heroRow.planned > 0 ? ` · ${fmt(heroRow.planned)}h more planned` : ""}</div>
          </div>
          <div className="tiles">
            {weekNights.length > 0 && <Tile l="Sleep" v={`${fmt(weekNights.reduce((a, n) => a + n.hours, 0) / weekNights.length)}h`} d={`per night (${weekNights.length}) · target ${fmt(data.sleep.targetHours)}h`} />}
            {gaming && <Tile l="Gaming" v={`${fmt(gaming.actual)}h`} d={`${gaming.actual <= gaming.hist[gaming.hist.length - 2] ? "↓" : "↑"} ${fmt(Math.abs(gaming.hist[gaming.hist.length - 2] - gaming.actual))}h vs. last week`} />}
            {unacc && <Tile l="Unaccounted" v={`${fmt(unacc.actual)}h`} d="gaps in your calendar" />}
            <Tile l="Applications" v={String(data.applicationCount ?? "—")} d={data.applicationCount === null ? "Apps sheet unavailable" : "applied Mon–Sun"} muted={data.applicationCount === null} />
            <Tile l="Wins" v={String(wins.data?.weekCount ?? "—")} d={wins.data ? `${wins.data.monthCount} this month` : "Trophy shelf"} href="#wins" />
          </div>
        </div>
        {data.insight && <div className="insight"><span>💡</span><div dangerouslySetInnerHTML={{ __html: data.insight }} /></div>}
        <CategoryTable rows={rows} elapsed={data.week.elapsed} isCurrent={data.week.isCurrent} histLabels={data.week.histLabels} />
      </section>

      <section className="card span-4">
        <h2>Next up</h2>
        <p className="sub">From your calendar · next 36 hours</p>
        {data.nextUp.length === 0 ? <p className="sub">Nothing scheduled.</p> : (
          <ul className="next">
            {data.nextUp.map((n, i) => (
              <li key={i}>
                <div className="bar-left" style={{ background: n.color }} />
                <div className="when"><b>{dayOf(n.start, data.now, tz)}</b>{timeOf(n.start, tz)}</div>
                <div><div className="t">{n.title}</div><div className="s">{n.cat} · {fmt((n.end - n.start) / 3_600_000)}h</div></div>
              </li>
            ))}
          </ul>
        )}
        <div style={{ height: 18 }} />
        <h2>Last night</h2>
        <p className="sub">From the Sleep event your Whoop webhook writes</p>
        <div className="tiles left">
          {last && <Tile l="Slept" v={`${fmt(last.hours)}h`} d={`${clock(last.bed)} → ${clock(last.wake)}`} />}
          {last7.length > 0 && <Tile l="Bedtime, 7-night avg" v={clock(avgBed)} d={`${avgBed > data.sleep.plannedBed ? "+" : ""}${Math.round(avgBed - data.sleep.plannedBed)} min vs. ${clock(data.sleep.plannedBed)} plan`} />}
          <Tile l="Recovery" v="—" d="Whoop API · phase 2" muted />
        </div>
      </section>

      <WinsLog key={winDate} view="week" date={winDate} week={data.week.start} state={wins} />
      <DriftAlerts tz={tz} />

      <div className="section-label">Your week, in your colors <span className={`tag ${data.source === "google" ? "live" : ""}`}>{data.source === "google" ? "live · calendar" : "sample"}</span></div>
      <section className="card span-12">
        <h2>{data.week.label}</h2>
        <p className="sub">Each row is a day, midnight to midnight. Overlaps counted once (the shortest event wins). Hover any block · click a day to open it.</p>
        <WeekStrip blocks={data.timeline} dayLabels={data.week.dayLabels} categoryNames={data.categoryNames} nowDay={nowParts.day} nowMin={nowParts.min} tzLabel={tz}
          dayHref={i => `/day?date=${shiftDays(data.week.start, i)}`} />
        <div className="legend">{data.legend.map(l => <span key={l.label}><span className="sw" style={{ background: l.color }} />{l.label}</span>)}</div>
      </section>
      <TimeRingCard key={`time-ring-${data.week.start}`} view="week" rows={rows} label={`${data.week.label} · compare your time`} />

      <div className="section-label">Sleep & recovery <span className={`tag ${data.source === "google" ? "live" : ""}`}>{data.source === "google" ? "live · calendar" : "sample"}</span><span className="tag preview">Whoop API · phase 2</span></div>
      <section className="card span-5">
        <h2>Bedtime vs. plan</h2>
        <p className="sub">Your Sleep block is planned for {clock(data.sleep.plannedBed)} · line = 7-night average · last {nights.length} nights</p>
        <BedtimeChart nights={nights} plannedBed={data.sleep.plannedBed} />
      </section>
      <section className="card span-4">
        <h2>Hours slept</h2>
        <p className="sub">Per night · target {data.sleep.targetHours}h · this week highlighted</p>
        <DurationChart nights={nights} target={data.sleep.targetHours} highlightFrom={data.week.start} />
      </section>
      <section className="card span-3">
        <h2>Recovery correlations</h2>
        <p className="sub">Needs the Whoop API (phase 2)</p>
        <div className="empty">Once Whoop recovery, HRV and strain are stored, this card answers:
          <ul>
            <li>How much does a 3 AM bedtime cost next-day recovery?</li>
            <li>Do late gaming nights show up in HRV?</li>
            <li>Recovery on Lift / BJJ days vs. rest days</li>
          </ul>
        </div>
      </section>

      <div className="section-label">Sunday review <span className="tag live">auto-filled</span></div>
      <section className="card span-12">
        <Review key={data.week.start} data={data} gaming={gaming} />
      </section>
    </div>
  );
}

function Tile({ l, v, d, muted, href }: { l: string; v: string; d: string; muted?: boolean; href?: string }) {
  const content = <><div className="l">{l}</div><div className="v" style={muted ? { color: "var(--ink-3)" } : undefined}>{v}</div><div className="d">{d}</div></>;
  return href ? <a className="tile wins-tile" href={href}>{content}</a> : <div className="tile">{content}</div>;
}

function CategoryTable({ rows, elapsed, isCurrent, histLabels }: { rows: Row[]; elapsed: number; isCurrent: boolean; histLabels: string[] }) {
  const tip = useTip();
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const line = (r: Row, child: boolean) => {
    const tgt = r.target === null ? "no target" : r.target === 0 ? "aim 0" : `${r.kind === "limit" ? "≤ " : ""}${fmt(r.target)}`;
    const open = !closed[r.id];
    return (
      <tr key={r.id} className={`${child ? "child" : ""} ${r.children ? `toggle ${open ? "open" : ""}` : ""}`}
        onClick={r.children ? () => setClosed(c => ({ ...c, [r.id]: open })) : undefined}>
        <td className="name">
          {!child && <span className="caret">{r.children ? "▶" : ""}</span>}
          <span className="sw" style={{ background: r.color, opacity: child ? 0.55 : 1 }} />{r.name}
        </td>
        <td className="barcell" {...tip(<><b>{r.name}</b><br />{fmt(r.actual)}h so far{r.planned > 0 ? ` · ${fmt(r.planned)}h still planned` : ""}{r.target ? <><br /><span className="k">{r.kind === "limit" ? "limit" : "target"} {fmt(r.target)}h · {Math.round((r.actual / r.target) * 100)}%{isCurrent && r.kind === "goal" && elapsed < 1 ? ` · pace mark ${fmt(r.target * elapsed)}h` : ""}</span></> : null}<br /><span className="k">last week {fmt(r.hist[r.hist.length - 2])}h</span></>)}>
          <Bullet row={r} elapsed={elapsed} showPace={isCurrent} />
        </td>
        <td className="num">{fmt(r.actual)} <span>/ {tgt}</span></td>
        <td className="status">{r.status && <><i style={{ background: STATUS_STYLE[r.status.level].c }}>{STATUS_STYLE[r.status.level].i}</i>{r.status.label}</>}</td>
        <td className="spark"><Sparkline hist={r.hist} color={r.color} labels={histLabels} /></td>
      </tr>
    );
  };
  return (
    <table className="cats">
      <thead><tr><th>Category</th><th>vs. Ideal Schedule</th><th className="r">Hours</th><th>Status</th><th>10 weeks</th></tr></thead>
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

function Review({ data, gaming }: { data: Data; gaming?: Row }) {
  const [plan, setPlan] = useState<{ cells: CellPlan[]; column: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const call = async (method: "GET" | "POST") => {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(`/api/review/sheet?week=${data.week.start}`, { method });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      setPlan(json);
      if (method === "POST") setMsg(`Wrote ${json.written} cell${json.written === 1 ? "" : "s"} to column "${json.column}".`);
    } catch (e) { setMsg((e as Error).message); }
    setBusy(false);
  };
  const toWrite = plan?.cells.filter(c => c.action === "write").length || 0;
  return (
    <div className="review">
      <div><h4>Top 3 distractions</h4>{data.review.distractions.length ? <ol>{data.review.distractions.map(([n, h]) => <li key={n}>{n} <span>{fmt(h)}h</span></li>)}</ol> : <p className="sub">None logged 🎉</p>}</div>
      <div><h4>Top 3 friends</h4>{data.review.friends.length ? <ol>{data.review.friends.map(([n, h]) => <li key={n}>{n} <span>{fmt(h)}h</span></li>)}</ol> : <p className="sub">No “w Name” events yet</p>}</div>
      <div>
        {gaming && <><h4>Gaming, week over week</h4><div className="big">{fmt(gaming.hist[gaming.hist.length - 2])}h → {fmt(gaming.actual)}h</div></>}
        <h4 style={{ marginTop: 14 }}>Unaccounted</h4><div>{fmt(data.review.unaccounted)}h of calendar gaps{data.review.unsorted.length ? ` · ${data.review.unsorted.length} unsorted titles: ${data.review.unsorted.slice(0, 4).join(", ")}` : ""}</div>
      </div>
      <div>
        <h4>Calendar Analysis tab · column “{data.review.sheetColumn}”</h4>
        <div className="sub" style={{ margin: 0 }}>Fills the week’s column from these numbers. Only empty cells are written. Anything you typed stays.</div>
        <button className="primary" disabled={busy} onClick={() => call("GET")}>Preview</button>
        {plan && <button className="primary" disabled={busy || toWrite === 0} onClick={() => call("POST")}>Write {toWrite} empty cell{toWrite === 1 ? "" : "s"}</button>}
        {msg && <div className="sub" style={{ marginTop: 8 }}>{msg}</div>}
        {plan && (
          <div className="sheet-plan">
            {plan.cells.map(c => (
              <div key={c.a1} className={c.action !== "write" ? "skip" : ""}><span>{c.label}</span><span>{c.action === "skip-filled" ? `keeps “${c.current}”` : c.value}</span></div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
