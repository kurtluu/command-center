"use client";
import { useEffect, useMemo, useState } from "react";
import {
  formatCycleDays,
  INSIGHT_WEEKS_OPTIONS,
  summarizeBoardInsights,
  type BoardInsightsPayload,
  type CompletedInsightCard,
  type InsightWeeks,
  type WeeklyInsightBucket,
} from "@/lib/board-insights-shared";
import { matchesCardScope, type CardScope } from "@/lib/board-search";
import { formatEstimate, type Card, type Project } from "@/lib/board-shared";
import styles from "./BoardInsights.module.css";
import { useTip, useWidth } from "./tooltip";

const THROUGHPUT_COLOR = "#5b9cf6";
const CYCLE_COLOR = "#a879e6";
const CREATED_FALLBACK_COLOR = "#8f96a3";

const roundedTop = (x: number, top: number, w: number, base: number) => {
  const r = Math.max(0, Math.min(4, w / 2, base - top));
  return `M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${base} Z`;
};

function scopeLabel(scope: CardScope, projects: ReadonlyMap<string, Project>): string {
  switch (scope.kind) {
    case "all": return "All cards";
    case "agents": return "Agents";
    case "agent": return scope.value;
    case "apps": return "Applications";
    case "area": return scope.value === "Unsorted" ? "No area" : scope.value;
    case "project": return projects.get(scope.value)?.name ?? "Project";
  }
}

function matchesCompletedScope(item: CompletedInsightCard, scope: CardScope) {
  return matchesCardScope(item as unknown as Card, scope);
}

export default function BoardInsights({
  cards,
  projects,
  scope,
  fetchedAt,
  onClose,
}: {
  cards: Card[];
  projects: ReadonlyMap<string, Project>;
  scope: CardScope;
  fetchedAt: number;
  onClose: () => void;
}) {
  const [weeks, setWeeks] = useState<InsightWeeks>(8);
  const [metric, setMetric] = useState<"points" | "cards">("points");
  const [payload, setPayload] = useState<BoardInsightsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/board/insights?weeks=${weeks}`, { signal: controller.signal, cache: "no-store" })
      .then(async res => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || res.statusText);
        if (!controller.signal.aborted) {
          setPayload(json as BoardInsightsPayload);
          setError(null);
        }
      })
      .catch(err => {
        if (!controller.signal.aborted) setError((err as Error).message);
      });
    return () => controller.abort();
  }, [weeks, fetchedAt]);

  const scopedBoardCards = useMemo(
    () => cards.filter(card => matchesCardScope(card, scope)),
    [cards, scope],
  );
  const scopedCompleted = useMemo(
    () => (payload?.completed ?? []).filter(item => matchesCompletedScope(item, scope)),
    [payload, scope],
  );

  const summary = useMemo(() => {
    if (!payload) return null;
    return summarizeBoardInsights(scopedCompleted, scopedBoardCards, weeks, payload.timezone, payload.generatedAt);
  }, [payload, scopedCompleted, scopedBoardCards, weeks]);

  const maxColPoints = useMemo(() => {
    if (!summary) return 1;
    return Math.max(1, ...summary.columns.map(c => c.points));
  }, [summary]);

  const estPct = summary && summary.estimatedRatio.total > 0
    ? Math.round((summary.estimatedRatio.estimated / summary.estimatedRatio.total) * 100)
    : 0;

  return (
    <section className={styles.panel} aria-label="Board insights">
      <div className={styles.header}>
        <div className={styles.titleGroup}>
          <h2 className={styles.title}>Insights</h2>
          <span className={styles.scopeBadge}>{scopeLabel(scope, projects)}</span>
        </div>
        <div className={styles.controls}>
          <div className={styles.segmented} role="group" aria-label="Time range">
            {INSIGHT_WEEKS_OPTIONS.map(option => (
              <button
                key={option}
                type="button"
                aria-pressed={weeks === option}
                onClick={() => setWeeks(option)}
              >
                {option}w
              </button>
            ))}
          </div>
          <button type="button" className="ghost" onClick={onClose}>Back to board</button>
        </div>
      </div>

      {error && <div className={styles.status} role="alert">Couldn&apos;t load insights: {error}</div>}
      {!error && !summary && <div className={styles.status} role="status">Loading insights…</div>}

      {summary && (
        <>
          <div className={styles.kpis}>
            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Weekly throughput</div>
              <div className={styles.kpiValue}>
                {metric === "points" ? `${summary.avgPointsPerWeek} pts/wk` : `${summary.avgCardsPerWeek}/wk`}
              </div>
              <div className={styles.kpiSub}>
                {summary.completedPoints} pts · {summary.completedCards} {summary.completedCards === 1 ? "card" : "cards"} in {weeks}w
              </div>
            </div>

            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Median cycle time</div>
              <div className={styles.kpiValue}>
                {summary.medianCycleDays !== null ? formatCycleDays(summary.medianCycleDays) : "—"}
              </div>
              <div className={styles.kpiSub}>
                {summary.avgCycleDays !== null
                  ? `Avg ${formatCycleDays(summary.avgCycleDays)} · ${summary.startedCycleCount}/${summary.totalCycleCount} from started`
                  : "No completed cards in range"}
              </div>
            </div>

            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Active WIP</div>
              <div className={styles.kpiValue}>
                {summary.wipPoints > 0 ? `${summary.wipPoints} pts` : `${summary.wipCards} cards`}
              </div>
              <div className={styles.kpiSub}>
                {summary.wipCards} {summary.wipCards === 1 ? "card" : "cards"} in progress or waiting
              </div>
            </div>

            <div className={styles.kpiCard}>
              <div className={styles.kpiLabel}>Estimated coverage</div>
              <div className={styles.kpiValue}>{estPct}%</div>
              <div className={styles.kpiSub}>
                {summary.estimatedRatio.estimated} of {summary.estimatedRatio.total} board cards estimated
              </div>
            </div>
          </div>

          <div className={styles.charts}>
            <article className={styles.chartCard}>
              <div className={styles.chartHead}>
                <div>
                  <h3 className={styles.chartTitle}>Throughput</h3>
                  <p className={styles.chartSub}>Completed {metric} per week (Mon–Sun)</p>
                </div>
                <div className={styles.segmented} role="group" aria-label="Throughput unit">
                  <button type="button" aria-pressed={metric === "points"} onClick={() => setMetric("points")}>Points</button>
                  <button type="button" aria-pressed={metric === "cards"} onClick={() => setMetric("cards")}>Cards</button>
                </div>
              </div>
              <div className={styles.chartBody}>
                {summary.completedCards > 0
                  ? <ThroughputChart
                      weeks={summary.weeks}
                      metric={metric}
                      avg={metric === "points" ? summary.avgPointsPerWeek : summary.avgCardsPerWeek}
                    />
                  : <div className={styles.empty}>No completed cards in the last {weeks} weeks for this filter.</div>}
              </div>
              {summary.completedCards > 0 && (
                <div className={styles.legend}>
                  <span className={styles.legendItem}>
                    <span className={styles.legendDot} style={{ background: THROUGHPUT_COLOR }} />
                    Weekly {metric}
                  </span>
                  <span className={styles.legendItem}>
                    <span className={styles.legendLine} style={{ background: "var(--good)" }} />
                    Avg {metric === "points" ? `${summary.avgPointsPerWeek} pts/wk` : `${summary.avgCardsPerWeek}/wk`}
                  </span>
                </div>
              )}
            </article>

            <article className={styles.chartCard}>
              <div className={styles.chartHead}>
                <div>
                  <h3 className={styles.chartTitle}>Cycle time</h3>
                  <p className={styles.chartSub}>Weekly median and individual cards (days to Done)</p>
                </div>
              </div>
              <div className={styles.chartBody}>
                {summary.totalCycleCount > 0
                  ? <CycleTimeChart weeks={summary.weeks} overallMedian={summary.medianCycleDays} />
                  : <div className={styles.empty}>No cycle time samples in the last {weeks} weeks for this filter.</div>}
              </div>
              <div className={styles.legend}>
                <span className={styles.legendItem}>
                  <span className={styles.legendLine} style={{ background: CYCLE_COLOR }} />
                  Weekly median
                </span>
                <span className={styles.legendItem}>
                  <span className={styles.legendDot} style={{ background: CYCLE_COLOR }} />
                  Started → Done
                </span>
                <span className={styles.legendItem}>
                  <span className={styles.legendDot} style={{ background: CREATED_FALLBACK_COLOR }} />
                  Created → Done
                </span>
                {summary.medianCycleDays !== null && (
                  <span className={styles.legendItem}>
                    <span className={styles.legendLine} style={{ background: "var(--good)" }} />
                    Overall median {formatCycleDays(summary.medianCycleDays)}
                  </span>
                )}
              </div>
            </article>
          </div>

          <article className={styles.columnsCard}>
            <div className={styles.chartHead}>
              <div>
                <h3 className={styles.chartTitle}>Points across columns</h3>
                <p className={styles.chartSub}>Current board load by status</p>
              </div>
            </div>
            <div className={styles.columnsGrid}>
              {summary.columns.map(col => (
                <div key={col.id} className={styles.colItem}>
                  <div className={styles.colName} title={col.name}>{col.name}</div>
                  <div className={styles.colStats}>
                    <span className={styles.colPts}>{col.points} pts</span>
                    <span className={styles.colCount}>{col.cards} {col.cards === 1 ? "card" : "cards"}</span>
                  </div>
                  <div className={styles.colTrack} aria-hidden="true">
                    <div
                      className={styles.colFill}
                      style={{
                        width: `${col.points > 0 ? Math.max(8, (col.points / maxColPoints) * 100) : 0}%`,
                        background: col.id === "done" ? "var(--good)" : col.id === "doing" ? CYCLE_COLOR : THROUGHPUT_COLOR,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </article>
        </>
      )}
    </section>
  );
}

function niceMax(raw: number, minMax = 4): number {
  const ceil = Math.max(minMax, Math.ceil(raw));
  if (ceil <= 5) return ceil;
  const step = ceil <= 12 ? 2 : ceil <= 30 ? 5 : 10;
  return Math.ceil(ceil / step) * step;
}

function ThroughputChart({
  weeks,
  metric,
  avg,
}: {
  weeks: WeeklyInsightBucket[];
  metric: "points" | "cards";
  avg: number;
}) {
  const tip = useTip();
  const [ref, W] = useWidth<HTMLDivElement>();
  const H = 224, L = 34, R = 12, T = 16, B = 28;
  const values = weeks.map(w => (metric === "points" ? w.points : w.cards));
  const max = niceMax(Math.max(...values, avg, 1), 4);
  const n = weeks.length;
  const plotW = Math.max(W - L - R, 1);
  const band = plotW / Math.max(n, 1);
  const bw = Math.max(Math.min(band * 0.56, 28), 6);
  const y = (v: number) => T + (1 - v / max) * (H - T - B);
  const ticks = [0, max / 2, max];

  return (
    <div ref={ref}>
      {W > 0 && (
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Weekly throughput in ${metric}`}>
          {ticks.map(v => (
            <g key={v}>
              <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke={v === 0 ? "var(--axis)" : "var(--grid)"} />
              <text x={L - 8} y={y(v) + 4} textAnchor="end" fontSize={11} fill="var(--ink-2)">
                {Number.isInteger(v) ? v : v.toFixed(1)}
              </text>
            </g>
          ))}
          {avg > 0 && (
            <line x1={L} x2={W - R} y1={y(avg)} y2={y(avg)} stroke="var(--good)" strokeWidth={1.5} strokeDasharray="4 3" />
          )}
          {weeks.map((week, i) => {
            const val = values[i];
            const x0 = L + i * band + (band - bw) / 2;
            const isLatest = i === n - 1;
            const preview = week.items.slice(0, 3);
            return (
              <g
                key={week.weekStart}
                {...tip(
                  <>
                    <b>{week.rangeLabel}</b>
                    <br />
                    {week.points} pts · {week.cards} {week.cards === 1 ? "card" : "cards"}
                    {preview.length > 0 && (
                      <>
                        <br />
                        <span className="k">
                          {preview.map(item => `${item.title}${item.estimate != null ? ` (${formatEstimate(item.estimate)})` : ""}`).join(" · ")}
                          {week.items.length > 3 ? ` +${week.items.length - 3} more` : ""}
                        </span>
                      </>
                    )}
                  </>,
                )}
              >
                {val > 0 && (
                  <path
                    d={roundedTop(x0, y(val), bw, y(0))}
                    fill={THROUGHPUT_COLOR}
                    fillOpacity={isLatest ? 1 : 0.65}
                  />
                )}
                <rect x={L + i * band} y={T} width={band} height={H - T - B} fill="transparent" />
                {(n <= 8 || i % 2 === 0 || isLatest) && (
                  <text x={L + i * band + band / 2} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--ink-2)">
                    {week.label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

function CycleTimeChart({
  weeks,
  overallMedian,
}: {
  weeks: WeeklyInsightBucket[];
  overallMedian: number | null;
}) {
  const tip = useTip();
  const [ref, W] = useWidth<HTMLDivElement>();
  const H = 224, L = 38, R = 12, T = 16, B = 28;

  const allValues = weeks.flatMap(w => w.items.map(i => i.cycleDays).filter((v): v is number => v !== null));
  const max = niceMax(Math.max(...allValues, overallMedian ?? 0, 1), 2);
  const n = weeks.length;
  const plotW = Math.max(W - L - R, 1);
  const band = plotW / Math.max(n, 1);
  const cx = (i: number) => L + i * band + band / 2;
  const y = (d: number) => T + (1 - Math.min(d, max) / max) * (H - T - B);
  const ticks = [0, max / 2, max];

  const medianPoints = weeks
    .map((w, i) => (w.medianCycleDays !== null ? { i, week: w, val: w.medianCycleDays } : null))
    .filter((p): p is { i: number; week: WeeklyInsightBucket; val: number } => p !== null);

  return (
    <div ref={ref}>
      {W > 0 && (
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Cycle time in days by week">
          {ticks.map(v => (
            <g key={v}>
              <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke={v === 0 ? "var(--axis)" : "var(--grid)"} />
              <text x={L - 8} y={y(v) + 4} textAnchor="end" fontSize={11} fill="var(--ink-2)">
                {Number.isInteger(v) ? `${v}d` : `${v.toFixed(1)}d`}
              </text>
            </g>
          ))}
          {overallMedian !== null && (
            <line
              x1={L} x2={W - R}
              y1={y(overallMedian)} y2={y(overallMedian)}
              stroke="var(--good)" strokeWidth={1.5} strokeDasharray="4 3"
            />
          )}
          {weeks.map((week, i) => {
            const items = week.items.filter((item): item is CompletedInsightCard & { cycleDays: number } => item.cycleDays !== null);
            const spread = Math.min(band * 0.45, 22);
            return (
              <g key={week.weekStart}>
                {items.map((item, idx) => {
                  const offset = items.length > 1 ? ((idx / (items.length - 1)) - 0.5) * spread : 0;
                  const dotX = cx(i) + offset;
                  const dotY = y(item.cycleDays);
                  const dotColor = item.cycleBasis === "started" ? CYCLE_COLOR : CREATED_FALLBACK_COLOR;
                  return (
                    <circle
                      key={item.id}
                      cx={dotX}
                      cy={dotY}
                      r={4}
                      fill={dotColor}
                      fillOpacity={0.5}
                      stroke="var(--card)"
                      strokeWidth={1.5}
                      {...tip(
                        <>
                          <b>{item.title}</b>
                          <br />
                          {formatCycleDays(item.cycleDays)}
                          {item.estimate != null ? ` · ${formatEstimate(item.estimate)}` : ""}
                          <br />
                          <span className="k">{item.cycleBasis === "started" ? "In progress → Done" : "Created → Done"}</span>
                        </>,
                      )}
                    />
                  );
                })}
                {(n <= 8 || i % 2 === 0 || i === n - 1) && (
                  <text x={cx(i)} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--ink-2)">
                    {week.label}
                  </text>
                )}
              </g>
            );
          })}
          {medianPoints.length > 1 && (
            <polyline
              points={medianPoints.map(p => `${cx(p.i)},${y(p.val)}`).join(" ")}
              fill="none"
              stroke={CYCLE_COLOR}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              pointerEvents="none"
            />
          )}
          {medianPoints.map(p => (
            <circle
              key={`med-${p.week.weekStart}`}
              cx={cx(p.i)}
              cy={y(p.val)}
              r={4.5}
              fill={CYCLE_COLOR}
              stroke="var(--card)"
              strokeWidth={2}
              {...tip(
                <>
                  <b>{p.week.rangeLabel}</b>
                  <br />
                  Median {formatCycleDays(p.val)}
                  {p.week.avgCycleDays !== null ? ` · Avg ${formatCycleDays(p.week.avgCycleDays)}` : ""}
                  <br />
                  <span className="k">{p.week.cards} completed {p.week.cards === 1 ? "card" : "cards"}</span>
                </>,
              )}
            />
          ))}
        </svg>
      )}
    </div>
  );
}
