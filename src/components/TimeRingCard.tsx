import { useEffect, useState } from "react";
import type { Row } from "@/lib/dashboard";
import type { DayRow } from "@/lib/day";
import { buildTimeRing, donutPaths } from "@/lib/time-ring";
import { fmt } from "./format";

type Props = { label: string } & ({ view: "week"; rows: Row[] } | { view: "day"; rows: DayRow[] });

export function TimeRingCard({ rows, view, label }: Props) {
  const { total, slices } = buildTimeRing(rows);
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const active = slices.find(slice => slice.id === (hovered ?? focused ?? selected));
  const paths = donutPaths(slices);
  const currentMax = slices[0]?.hours ?? 0;
  const historyMax = Math.max(currentMax, ...slices.map(slice => Math.max(slice.lastWeek ?? 0, slice.avg ?? 0)));
  const toggle = (id: string) => setSelected(current => current === id ? null : id);
  const canClear = selected !== null || active !== undefined;

  useEffect(() => {
    if (!canClear) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setHovered(null);
        setFocused(null);
        setSelected(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canClear]);

  return (
    <section className="card span-12 time-ring">
      <h2>Time by category</h2>
      <p className="sub">{label}</p>
      {total === 0 ? <div className="empty">No time logged yet.</div> : (
        <>
          <div className="time-ring-chart">
            <svg viewBox="-112 -112 224 224" role="group" aria-label="Time by category ring">
              {slices.map((slice, i) => (
                <path key={slice.id} d={paths[i]} fill={slice.color} stroke="none" role="button" tabIndex={0}
                  aria-label={`${slice.name}: ${fmt(slice.hours)} hours, ${Math.round(slice.pct)}% of logged time`}
                  aria-pressed={selected === slice.id} opacity={!active || active.id === slice.id ? 1 : 0.45}
                  onPointerEnter={() => setHovered(slice.id)} onPointerLeave={() => setHovered(null)}
                  onFocus={() => setFocused(slice.id)} onBlur={() => setFocused(null)}
                  onClick={() => toggle(slice.id)} onKeyDown={event => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      if (!event.repeat) toggle(slice.id);
                    }
                  }} />
              ))}
            </svg>
            <div className="time-ring-readout">
              <strong>{fmt(active?.hours ?? total)}h</strong>
              <span>{active ? active.name : "Logged time"}</span>
            </div>
          </div>
          <table className="time-ring-table">
            <thead>
              <tr>
                <th scope="col">Category</th>
                <th scope="col">{view === "week" ? "Current" : "Hours"}</th>
                {view === "week" ? (
                  <><th scope="col">Last week</th><th scope="col" title="Average of the prior weeks">Avg</th></>
                ) : <th scope="col">Share</th>}
              </tr>
            </thead>
            <tbody>
              {slices.map(slice => (
                <tr key={slice.id} data-active={active?.id === slice.id}
                  onPointerEnter={() => setHovered(slice.id)} onPointerLeave={() => setHovered(null)}
                  onClick={() => toggle(slice.id)}>
                  <th scope="row">
                    <button type="button" aria-pressed={selected === slice.id}
                      onFocus={() => setFocused(slice.id)} onBlur={() => setFocused(null)}>
                      <span className="time-ring-dot" style={{ background: slice.color }} aria-hidden="true" />{slice.name}
                    </button>
                  </th>
                  <TimeCell value={slice.hours} max={view === "week" ? historyMax : currentMax} color={slice.color} />
                  {view === "week" ? (
                    <><TimeCell value={slice.lastWeek} max={historyMax} color={slice.color} muted /><TimeCell value={slice.avg} max={historyMax} color={slice.color} muted /></>
                  ) : <td>{Math.round(slice.pct)}%</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

function TimeCell({ value, max, color, muted }: { value: number | null; max: number; color: string; muted?: boolean }) {
  return (
    <td className={muted ? "time-ring-history" : undefined}>
      {value === null ? "—" : (
        <>
          {fmt(value)}h
          <div className="time-ring-progress" aria-hidden="true">
            <span style={{ width: `${value / max * 100}%`, background: color }} />
          </div>
        </>
      )}
    </td>
  );
}
