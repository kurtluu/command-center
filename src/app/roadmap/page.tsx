import { connection } from "next/server";
import { Suspense, type CSSProperties } from "react";
import { getRoadmap } from "@/lib/board";
import { DAY_MS } from "@/lib/roadmap";
import RoadmapHeader from "./header";
import styles from "./roadmap.module.css";

export const metadata = { title: "Roadmap · Command Center" };

const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const fullDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const dateLabel = (day: number) => fullDate.format(day * DAY_MS);
const dateRange = (start: number, end: number) => fullDate.formatRange(start * DAY_MS, end * DAY_MS);

function Timeline({ rows, range }: Pick<Awaited<ReturnType<typeof getRoadmap>>, "rows" | "range">) {
  const start = range?.start ?? 0;
  const span = range ? Math.max(range.end - start + 1, 7) : 7;
  const ticks = Array.from({ length: 5 }, (_, i) => start + Math.round(i * (span - 1) / 4));
  const position = (day: number, offset = 0.5) => `${100 * (day - start + offset) / span}%`;

  return (
    <div className={styles.scroll} tabIndex={0} role="region" aria-label="Project timeline">
      <table className={styles.timeline}>
        <thead><tr>
          <th scope="col">Project / card progress</th>
          <th scope="col">
            {range ? (
              <>
                <span className={styles.visuallyHidden}>Timeline dates</span>
                <div className={styles.axis} aria-hidden="true">
                  {ticks.map(day => <span key={day} style={{ left: position(day) }}>{shortDate.format(day * DAY_MS)}</span>)}
                </div>
              </>
            ) : "Timeline"}
          </th>
        </tr></thead>
        <tbody>
          {rows.map(row => {
            const { project, total, done, milestones, start, end } = row;
            const percent = total ? done / total * 100 : 0;
            const dated = start !== null && end !== null;
            return (
              <tr key={project.id} style={{ "--project-color": project.color } as CSSProperties}>
                <th scope="row">
                  <div className={styles.project}><span />{project.name}</div>
                  <div className={styles.projectMeta}>{[project.area, !project.active && "Inactive"].filter(Boolean).join(" · ")}</div>
                  <div className={styles.progress}>
                    <span>{total ? `${done} of ${total} cards done` : "No linked cards"}</span>
                    {total > 0 && <span>{Math.round(percent)}%</span>}
                  </div>
                  <div className={styles.meter} aria-hidden="true"><span style={{ width: `${percent}%` }} /></div>
                </th>
                <td>
                  {dated ? (
                    <>
                      <div className={styles.rail} aria-hidden="true">
                        {ticks.map(day => <span key={day} className={styles.tick} style={{ left: position(day) }} />)}
                        <div className={styles.bar} style={{ left: position(start, 0), width: `${100 * (end - start + 1) / span}%` }}>
                          <span style={{ width: `${percent}%` }} />
                        </div>
                        {milestones.map(({ day, cards }) => (
                          <span key={day} className={styles.marker} style={{ left: position(day) }} title={cards.map(c => c.title).join(", ")} />
                        ))}
                      </div>
                      <div className={styles.dates}>{dateRange(start, end)}</div>
                      {milestones.length > 0 && (
                        <ul className={styles.milestones} aria-label="Milestones">
                          {milestones.flatMap(({ day, cards }) => cards.map(card => (
                            <li key={card.id}>
                              <span aria-label={card.done ? "Done" : "Not done"} role="img">{card.done ? "✓" : "◆"}</span>
                              <time dateTime={new Date(day * DAY_MS).toISOString().slice(0, 10)} title={dateLabel(day)}>{shortDate.format(day * DAY_MS)}</time>
                              {card.title}
                            </li>
                          )))}
                        </ul>
                      )}
                    </>
                  ) : <span className={styles.dates}>No dated cards</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

async function RoadmapContent() {
  await connection();
  let data: Awaited<ReturnType<typeof getRoadmap>>;
  try {
    data = await getRoadmap();
  } catch {
    return <p className="card" role="alert">Couldn’t load the roadmap. Refresh the page to try again.</p>;
  }
  const { rows, range, source } = data;
  return (
    <>
      <div className={styles.description}>
        <span>{rows.length} {rows.length === 1 ? "project" : "projects"}{range && ` · ${dateRange(range.start, range.end)}`}</span>
        {source === "sample" && <span className="pill warn"><span className="dot" />Sample board</span>}
      </div>
      {rows.length ? <Timeline rows={rows} range={range} /> : <p className={styles.empty}>No board projects yet.</p>}
    </>
  );
}

export default function Page() {
  return (
    <div className="wrap">
      <RoadmapHeader />
      <main className={`card ${styles.panel}`}>
        <div className={styles.intro}>
          <h2>Roadmap</h2>
          <p>Project dates come from linked cards. Due dates mark milestones, and progress counts all completed cards.</p>
        </div>
        <Suspense fallback={<p className={styles.empty} role="status">Loading roadmap…</p>}>
          <RoadmapContent />
        </Suspense>
      </main>
    </div>
  );
}
