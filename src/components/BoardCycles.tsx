import { cycleLabel, type CardCycle, type CycleVelocity } from "@/lib/cycles";
import styles from "./BoardCycles.module.css";

export function CardCycleTag({ cycle }: { cycle: CardCycle }) {
  const label = cycle.start ? cycleLabel(cycle.start) : null;
  return <span className={`ktag ${cycle.carriedOver ? styles.carried : ""}`}
    title={label ? `Cycle ${label}${cycle.carriedOver ? " · carried over from an earlier cycle" : ""}` : "No completion date recorded"}>
    {label ? `${cycle.carriedOver ? "Carried over" : "Cycle"} · ${label}` : "Cycle unknown"}
  </span>;
}

export default function BoardCycles({ velocity, carriedOver }: { velocity: CycleVelocity[]; carriedOver: number }) {
  const current = velocity.at(-1)!;
  const peak = Math.max(1, ...velocity.map(cycle => cycle.done));
  return (
    <section className={styles.panel} aria-label="Weekly cycles">
      <div>
        <p className={styles.kicker}>Current cycle</p>
        <h2 className={styles.range}>{cycleLabel(current.start)}</h2>
        <p className={styles.stats}>{current.done} done <span aria-hidden="true">·</span> {carriedOver} carried over</p>
        <p className={styles.note}>Unfinished cards roll into the next cycle on Monday.</p>
      </div>
      <figure className={styles.chart}>
        <figcaption><strong>Velocity</strong><span>Cards done per cycle</span></figcaption>
        <ol className={styles.bars}>
          {velocity.map(({ start, done }) => {
            const isCurrent = start === current.start;
            return <li key={start} className={isCurrent ? styles.current : undefined} aria-current={isCurrent ? "true" : undefined}
              title={`${cycleLabel(start)}: ${done} done${isCurrent ? " (current cycle)" : ""}`}>
              <span className={styles.count}>{done}</span>
              <div className={styles.track} aria-hidden="true">
                <div className={styles.bar} style={{ height: done ? `${done / peak * 100}%` : 2 }} />
              </div>
              <span className={styles.date}><span className={styles.srOnly}> done in cycle starting </span>{cycleLabel(start).split(" – ")[0]}</span>
            </li>;
          })}
        </ol>
      </figure>
    </section>
  );
}
