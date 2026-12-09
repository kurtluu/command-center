"use client";
import { useId } from "react";
import type { Row } from "@/lib/dashboard";
import type { DayBlock, DayGap } from "@/lib/day";
import type { SleepNight, TimelineBlock } from "@/lib/types";
import { clock, fmt, hm, shortMd } from "./format";
import { useTip, useWidth } from "./tooltip";

// Chart specs: 2px lines, ≥8px markers with a 2px surface ring, ≤24px bars with a 4px rounded data end,
// hairline recessive grid, text in text inks (never the series color), hover on every mark.

const roundedTop = (x: number, top: number, w: number, base: number) => {
  const r = Math.max(0, Math.min(4, w / 2, base - top));
  return `M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${base} Z`;
};

export function Sparkline({ hist, color, labels }: { hist: number[]; color: string; labels: string[] }) {
  const tip = useTip();
  const w = 92, h = 26, max = Math.max(...hist, 1), n = hist.length;
  const x = (i: number) => 3 + (i * (w - 8)) / (n - 1);
  const y = (v: number) => h - 4 - (v / max) * (h - 8);
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} {...tip(<>{hist.map((v, i) => <div key={i}><span className="k">{labels[i]}</span> {fmt(v)}h</div>)}</>)}>
      <polyline points={hist.map((v, i) => `${x(i)},${y(v)}`).join(" ")} fill="none" stroke="var(--ink-3)" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(n - 1)} cy={y(hist[n - 1])} r={3.5} fill={color} stroke="var(--card)" strokeWidth={2} />
    </svg>
  );
}

/** Actual (solid) + still-planned (faint) against a target tick at 2/3 of the track; pace tick for the current week. */
type BulletRow = Pick<Row, "target" | "actual" | "planned" | "kind" | "color"> & { children?: { actual: number; color: string }[] };

/** Actual (solid) + still planned (faded) against a target tick. `scaleMax` overrides the default 1.5 × target scale. */
export function Bullet({ row, elapsed, showPace, scaleMax }: { row: BulletRow; elapsed: number; showPace: boolean; scaleMax?: number }) {
  const W = 100, H = 14;
  const scale = scaleMax || (row.target ? row.target * 1.5 : 20);
  const a = Math.min(row.actual / scale, 1) * W;
  const p = Math.min((row.actual + row.planned) / scale, 1) * W;
  const targetX = row.target ? (row.target / scale) * W : null;
  const paceX = row.target && showPace && row.kind === "goal" && elapsed < 1 ? ((row.target * elapsed) / scale) * W : null;
  // A group whose children have different colors (Break: yellow + red doomscroll) shows each child's share as
  // its own segment, with a small gap between segments, clipped to one rounded bar.
  const clipId = useId();
  const segColors = new Set((row.children || []).filter(c => c.actual > 0).map(c => c.color));
  let segs: { x: number; w: number; color: string }[] | null = null;
  if (row.children && segColors.size > 1 && a > 0) {
    let x = 0;
    segs = row.children.filter(c => c.actual > 0).map(c => {
      const w = (c.actual / row.actual) * a;
      const s = { x, w, color: c.color };
      x += w;
      return s;
    });
  }
  return (
    <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ display: "block" }}>
      <rect x={0} y={3} width={W} height={8} rx={4} fill="var(--track)" />
      {p > a && <rect x={0} y={3} width={p} height={8} rx={4} fill={row.color} opacity={0.3} />}
      {a > 0 && !segs && <rect x={0} y={3} width={Math.max(a, 1.5)} height={8} rx={4} fill={row.color} />}
      {segs && (
        <>
          <clipPath id={clipId}><rect x={0} y={3} width={a} height={8} rx={4} /></clipPath>
          <g clipPath={`url(#${clipId})`}>
            {segs.map((s, i) => <rect key={i} x={s.x + (i ? 0.4 : 0)} y={3} width={Math.max(s.w - (i ? 0.4 : 0), 0.3)} height={8} fill={s.color} />)}
          </g>
        </>
      )}
      {paceX !== null && <rect x={paceX - 0.4} y={2} width={0.8} height={10} fill="var(--ink-2)" />}
      {targetX !== null && <rect x={targetX - 0.6} y={0} width={1.2} height={H} fill="var(--ink)" />}
    </svg>
  );
}

export function WeekStrip({ blocks, dayLabels, categoryNames, nowDay, nowMin, tzLabel, dayHref }: {
  blocks: (TimelineBlock & { color: string })[]; dayLabels: string[];
  categoryNames: Record<string, string>; nowDay: number | null; nowMin: number; tzLabel: string;
  dayHref?: (dayIndex: number) => string;
}) {
  const tip = useTip();
  const [ref, W] = useWidth<HTMLDivElement>();
  const rowH = 30, gap = 6, L = 44, T = 18;
  const H = T + 7 * (rowH + gap);
  const x = (m: number) => L + (m / 1440) * (W - L - 4);
  const weekday = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  return (
    <div ref={ref}>
      {W > 0 && (
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Week timeline (${tzLabel})`}>
          {Array.from({ length: 9 }, (_, k) => k * 3).map(h => (
            <g key={h}>
              <line x1={x(h * 60)} x2={x(h * 60)} y1={T - 4} y2={H - gap} stroke="var(--grid)" />
              {h < 24 && <text x={x(h * 60) + 3} y={11} fontSize={11} fill="var(--ink-2)">{h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`}</text>}
            </g>
          ))}
          {weekday.map((d, i) => (
            dayHref
              ? <a key={d} href={dayHref(i)} className="daylink"><text x={0} y={T + i * (rowH + gap) + rowH / 2 + 4} fontSize={12} fill="var(--ink-2)" textDecoration="underline">{d}</text><title>{`Open ${d} ${dayLabels[i]}`}</title></a>
              : <text key={d} x={0} y={T + i * (rowH + gap) + rowH / 2 + 4} fontSize={12} fill="var(--ink-2)">{d}</text>
          ))}
          {blocks.map((b, k) => {
            const y0 = T + b.day * (rowH + gap), x0 = x(b.s), w = Math.max(x(b.e) - x0 - 1.5, 1);
            const maxChars = Math.floor((w - 12) / 6.2);
            return (
              <g key={k} {...tip(<><b>{b.title}</b><br />{weekday[b.day]} {dayLabels[b.day]} · {clock(b.s)} – {clock(b.e)}<br /><span className="k">{categoryNames[b.cat] || b.cat} · {fmt((b.e - b.s) / 60)}h</span></>)}>
                <rect x={x0} y={y0} width={w} height={rowH} rx={Math.min(4, w / 2)} fill={b.color} />
                {w > 60 && (
                  <text x={x0 + 6} y={y0 + rowH / 2 + 4} fontSize={11} fill="#fff" pointerEvents="none">
                    {b.title.length > maxChars ? b.title.slice(0, Math.max(maxChars - 1, 1)) + "…" : b.title}
                  </text>
                )}
              </g>
            );
          })}
          {nowDay !== null && (
            <g pointerEvents="none">
              <line x1={x(nowMin)} x2={x(nowMin)} y1={T + nowDay * (rowH + gap) - 3} y2={T + nowDay * (rowH + gap) + rowH + 3} stroke="var(--critical)" strokeWidth={2} />
              <circle cx={x(nowMin)} cy={T + nowDay * (rowH + gap) - 3} r={4} fill="var(--critical)" />
            </g>
          )}
        </svg>
      )}
    </div>
  );
}

const SLEEP_COLOR = "#039BE5";

export function BedtimeChart({ nights, plannedBed }: { nights: SleepNight[]; plannedBed: number }) {
  const tip = useTip();
  const [ref, W] = useWidth<HTMLDivElement>();
  const H = 210, L = 64, R = 12, T = 10, B = 24;
  const lo = Math.min(-60, ...nights.map(n => n.bed)), hi = Math.max(6 * 60, ...nights.map(n => Math.min(n.bed, 10 * 60)));
  const y0 = Math.floor(lo / 120) * 120, y1 = Math.ceil(hi / 120) * 120;
  const n = nights.length;
  const x = (i: number) => L + (i * (W - L - R)) / Math.max(n - 1, 1);
  const y = (m: number) => T + ((m - y0) / (y1 - y0)) * (H - T - B);
  const roll = nights.map((_, i) => { const w = nights.slice(Math.max(0, i - 6), i + 1); return w.reduce((a, b) => a + b.bed, 0) / w.length; });
  const ticks: number[] = []; for (let m = y0; m <= y1; m += 120) ticks.push(m);
  const xTicks = n ? [0, Math.floor(n / 3), Math.floor((2 * n) / 3), n - 1] : [];
  return (
    <div ref={ref}>
      {W > 0 && n > 0 && (
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
          {ticks.map(m => (
            <g key={m}>
              <line x1={L} x2={W - R} y1={y(m)} y2={y(m)} stroke="var(--grid)" />
              <text x={L - 8} y={y(m) + 4} textAnchor="end" fontSize={11} fill="var(--ink-2)">{clock(m)}</text>
            </g>
          ))}
          <line x1={L} x2={W - R} y1={y(plannedBed)} y2={y(plannedBed)} stroke="var(--good)" strokeWidth={1.5} />
          <text x={W - R} y={y(plannedBed) - 5} textAnchor="end" fontSize={11} fill="var(--ink-2)">planned {clock(plannedBed)}</text>
          <polyline points={roll.map((m, i) => `${x(i)},${y(m)}`).join(" ")} fill="none" stroke={SLEEP_COLOR} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {nights.map((nt, i) => (
            <g key={nt.date} {...tip(<><b>{shortMd(nt.date)}</b> · bed {clock(nt.bed)}<br /><span className="k">{nt.bed > plannedBed ? `+${nt.bed - plannedBed} min vs plan` : "on time"} · 7-night avg {clock(roll[i])}</span></>)}>
              <circle cx={x(i)} cy={y(Math.min(nt.bed, y1))} r={4} fill={SLEEP_COLOR} fillOpacity={0.45} stroke="var(--card)" strokeWidth={2} />
              <rect x={x(i) - 6} y={T} width={12} height={H - T - B} fill="transparent" />
            </g>
          ))}
          {xTicks.map(i => <text key={i} x={x(i)} y={H - 6} textAnchor="middle" fontSize={11} fill="var(--ink-2)">{shortMd(nights[i].date)}</text>)}
        </svg>
      )}
    </div>
  );
}

export function DurationChart({ nights, target, highlightFrom }: { nights: SleepNight[]; target: number; highlightFrom: string }) {
  const tip = useTip();
  const [ref, W] = useWidth<HTMLDivElement>();
  const H = 210, L = 30, R = 8, T = 10, B = 24, max = Math.max(10, Math.ceil(Math.max(...nights.map(n => n.hours), 0)));
  const n = nights.length, band = (W - L - R) / Math.max(n, 1), bw = Math.max(Math.min(band - 2, 24), 1);
  const y = (h: number) => T + (1 - h / max) * (H - T - B);
  const xTicks = n ? [0, Math.floor(n / 3), Math.floor((2 * n) / 3), n - 1] : [];
  return (
    <div ref={ref}>
      {W > 0 && n > 0 && (
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
          {Array.from({ length: max / 2 + 1 }, (_, k) => k * 2).map(h => (
            <g key={h}>
              <line x1={L} x2={W - R} y1={y(h)} y2={y(h)} stroke={h === 0 ? "var(--axis)" : "var(--grid)"} />
              <text x={L - 6} y={y(h) + 4} textAnchor="end" fontSize={11} fill="var(--ink-2)">{h}</text>
            </g>
          ))}
          {nights.map((nt, i) => {
            const x0 = L + i * band + (band - bw) / 2;
            return (
              <g key={nt.date} {...tip(<><b>{shortMd(nt.date)}</b> · {fmt(nt.hours)}h<br /><span className="k">{clock(nt.bed)} → {clock(nt.wake)}</span></>)}>
                <path d={roundedTop(x0, y(Math.min(nt.hours, max)), bw, y(0))} fill={SLEEP_COLOR} fillOpacity={nt.date >= highlightFrom ? 1 : 0.45} />
                <rect x={L + i * band} y={T} width={band} height={H - T - B} fill="transparent" />
              </g>
            );
          })}
          <line x1={L} x2={W - R} y1={y(target)} y2={y(target)} stroke="var(--good)" strokeWidth={1.5} />
          <text x={W - R} y={y(target) - 5} textAnchor="end" fontSize={11} fill="var(--ink-2)">{target}h</text>
          {xTicks.map(i => <text key={i} x={L + i * band + band / 2} y={H - 6} textAnchor="middle" fontSize={11} fill="var(--ink-2)">{shortMd(nights[i].date)}</text>)}
        </svg>
      )}
    </div>
  );
}

/**
 * One day, midnight to midnight: logged blocks solid, still-planned blocks faded, unlogged gaps hatched,
 * and a now-line. `minutes` is the day's length (1380/1500 on DST days).
 */
export function DayStrip({ blocks, gaps, minutes, nowMin, categoryNames }: {
  blocks: DayBlock[]; gaps: DayGap[]; minutes: number; nowMin: number | null; categoryNames: Record<string, string>;
}) {
  const tip = useTip();
  const hatch = useId();
  const [ref, W] = useWidth<HTMLDivElement>();
  const T = 18, rowH = 54, H = T + rowH + 4;
  const x = (m: number) => 2 + (m / minutes) * (W - 4);
  const step = W < 520 ? 6 : 3;
  return (
    <div ref={ref}>
      {W > 0 && (
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Day timeline">
          <defs>
            <pattern id={hatch} width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width={6} height={6} fill="var(--card-2)" />
              <line x1={0} y1={0} x2={0} y2={6} stroke="var(--ink-3)" strokeWidth={1.5} />
            </pattern>
          </defs>
          {Array.from({ length: 24 / step + 1 }, (_, k) => k * step).map(h => (
            <g key={h}>
              <line x1={x(h * 60)} x2={x(h * 60)} y1={T - 4} y2={H - 2} stroke="var(--grid)" />
              {h < 24 && <text x={x(h * 60) + 3} y={11} fontSize={11} fill="var(--ink-2)">{h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`}</text>}
            </g>
          ))}
          {gaps.map((g, k) => (
            <rect key={`g${k}`} x={x(g.s)} y={T} width={Math.max(x(g.e) - x(g.s) - 1.5, 1)} height={rowH} rx={4} fill={`url(#${hatch})`}
              {...tip(<><b>Unlogged</b><br />{clock(g.s)} – {clock(g.e)} · {hm((g.e - g.s) / 60)}<br /><span className="k">Not on your calendar yet</span></>)} />
          ))}
          {blocks.map((b, k) => {
            const x0 = x(b.s), w = Math.max(x(b.e) - x0 - 1.5, 1);
            const maxChars = Math.floor((w - 12) / 6.2);
            return (
              <g key={k} {...tip(<><b>{b.title}</b><br />{clock(b.s)} – {clock(b.e)}{b.planned ? " · planned" : ""}<br /><span className="k">{categoryNames[b.cat] || b.cat} · {hm((b.e - b.s) / 60)}</span></>)}>
                <rect x={x0} y={T} width={w} height={rowH} rx={Math.min(4, w / 2)} fill={b.color} opacity={b.planned ? 0.4 : 1} />
                {w > 52 && (
                  <text x={x0 + 6} y={T + rowH / 2 + 4} fontSize={11.5} fill={b.planned ? "var(--ink)" : "#fff"} pointerEvents="none">
                    {b.title.length > maxChars ? b.title.slice(0, Math.max(maxChars - 1, 1)) + "…" : b.title}
                  </text>
                )}
              </g>
            );
          })}
          {nowMin !== null && (
            <g pointerEvents="none">
              <line x1={x(nowMin)} x2={x(nowMin)} y1={T - 4} y2={T + rowH + 3} stroke="var(--critical)" strokeWidth={2} />
              <circle cx={x(nowMin)} cy={T - 4} r={4} fill="var(--critical)" />
            </g>
          )}
        </svg>
      )}
    </div>
  );
}
