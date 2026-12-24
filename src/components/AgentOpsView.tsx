"use client";

import { useState, type ReactNode } from "react";
import styles from "@/app/agents/agents.module.css";
import { brokenSources, bySeverity, needsAttention, recency, summarize } from "@/lib/agent-ops/health";
import type { Health, Item, Kind, Snapshot, Source } from "@/lib/agent-ops/types";
import { ago, usePolled, useTheme, ViewSwitch } from "./shell";

const LINEAR_URL = "https://linear.app/luuper";

const HEALTH: Record<Health, string> = {
  failing: "Failing", warning: "Warning", running: "Running", healthy: "Healthy", disabled: "Disabled", unknown: "Unknown",
};
const KINDS: Record<Kind, string> = { work: "Current work", automation: "Automations", skill: "Skills" };

const when = (ms?: number | null) => (ms ? new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : null);
const whenAgo = (ms?: number | null) => (!ms ? null : ms > Date.now() || Date.now() - ms > 48 * 3_600_000 ? when(ms) : ago(ms));
const duration = (ms?: number | null) => (ms === null || ms === undefined ? null : ms < 1000 ? `${Math.round(ms)} ms` : ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);

function Badge({ health, label }: { health: Health; label?: string }) {
  return <span className={`${styles.badge} ${styles[health]}`}>{label ?? HEALTH[health]}</span>;
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className={styles.facts}>
      {rows.filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => (
        <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
      ))}
    </dl>
  );
}

function summaryLine(item: Item): string {
  const parts = item.kind === "skill"
    ? [item.agent, item.description]
    : item.kind === "automation"
      ? [item.agent, item.type, item.schedule, item.lastRunAt ? `last ${whenAgo(item.lastRunAt)}` : "last run unknown", item.nextRunAt ? `next ${when(item.nextRunAt)}` : null]
      : [item.agent, item.type, item.status, whenAgo(item.updatedAt ?? item.startedAt)];
  return parts.filter(Boolean).join(" · ");
}

function details(item: Item, source?: Source): [string, ReactNode][] {
  const common: [string, ReactNode][] = [
    ["Source", source?.label ?? item.type],
    ["Data checked", source ? ago(source.checkedAt) : null],
    ["Location", item.location],
    ["Link", item.link ? <a href={item.link} target={item.link.startsWith("/") ? undefined : "_blank"} rel="noreferrer">Open source</a> : null],
  ];
  if (item.kind === "skill") {
    return [
      ...common,
      ["Version", item.version ?? "unknown"],
      ["Content hash", item.hash ?? "unknown"],
      ["Last modified", when(item.updatedAt) ?? "unknown"],
      ["Last used", "unknown (no usage telemetry)"],
    ];
  }
  if (item.kind === "work") return [...common, ["Status", item.status], ["Started", when(item.startedAt)], ["Last updated", when(item.updatedAt)]];
  return [
    ["Schedule", item.schedule ?? "unknown"],
    ["Raw schedule", item.rawSchedule],
    ["Timezone", item.timezone],
    ["Enabled", item.enabled === true ? "Yes" : item.enabled === false ? "No" : "unknown"],
    ["Last run", when(item.lastRunAt) ?? "unknown"],
    ["Next run", when(item.nextRunAt) ?? "unknown"],
    ["Last duration", duration(item.lastDurationMs) ?? "unknown"],
    ["Last result", item.lastResult ?? "unknown"],
    ["Consecutive failures", item.failures ?? "unknown"],
    ["Error", item.error],
    ...common,
  ];
}

function Row({ item, source }: { item: Item; source?: Source }) {
  return (
    <li>
      <details className={styles.row}>
        <summary>
          <Badge health={item.health} label={item.kind === "work" && (item.health === "unknown" || item.health === "healthy") ? item.status : item.kind === "skill" && item.health === "healthy" ? "OK" : undefined} />
          <span className={styles.main}>
            <span className={styles.name}>{item.name}</span>
            <span className={styles.line}>{summaryLine(item)}</span>
            {item.reasons.length > 0 && item.health !== "healthy" && <span className={styles.reason}>{item.reasons.join(" · ")}</span>}
          </span>
        </summary>
        <div className={styles.detail}>
          {item.description && <p>{item.description}</p>}
          <Facts rows={details(item, source)} />
          {!!item.history?.length && (
            <>
              <h3>Recent runs</h3>
              <ul className={styles.history}>
                {item.history.slice(0, 10).map((run, i) => (
                  <li key={i}>{when(run.startedAt) ?? "unknown time"} · {run.status}{run.startedAt && run.finishedAt ? ` · ${duration(run.finishedAt - run.startedAt)}` : ""}{run.error ? ` · ${run.error}` : ""}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      </details>
    </li>
  );
}

function Rows({ items, sources }: { items: Item[]; sources: Map<string, Source> }) {
  return <ul className={styles.list}>{items.map(i => <Row key={i.id} item={i} source={sources.get(i.sourceId)} />)}</ul>;
}

const byAgent = (items: Item[]) => [...new Set(items.map(i => i.agent))].sort().map(agent => [agent, items.filter(i => i.agent === agent)] as const);

export default function AgentOpsView() {
  const [, toggleTheme] = useTheme();
  const { data, error } = usePolled<Snapshot>("/api/agents");
  const [search, setSearch] = useState("");
  const [agent, setAgent] = useState("");
  const [kind, setKind] = useState("");
  const [health, setHealth] = useState("");

  const header = (
    <header className="top">
      <h1>Command Center</h1>
      <ViewSwitch view="agents" />
      <span className="spacer" />
      {data && (
        <span className={`pill ${error ? "err" : ""}`}>
          <span className="dot" />
          {error ? `Refresh failed · showing data from ${ago(data.generatedAt)}` : `Checked ${ago(data.generatedAt)}`}
        </span>
      )}
      <button className="ghost" onClick={toggleTheme}>Toggle theme</button>
    </header>
  );

  if (!data) {
    return (
      <div className="wrap">
        {header}
        <main className="card" role="status">{error ? `Agent status couldn't be loaded: ${error}` : "Checking agents, skills and automations…"}</main>
      </div>
    );
  }

  const sources = new Map(data.sources.map(s => [s.id, s]));
  const query = search.trim().toLowerCase();
  const filtering = !!(query || agent || kind || health);
  const items = data.items.filter(i =>
    (!agent || i.agent === agent) && (!kind || i.kind === kind) && (!health || i.health === health)
    && (!query || [i.name, i.agent, i.description, i.type, i.location, ...i.reasons].some(v => v?.toLowerCase().includes(query))));
  const ofKind = (k: Kind) => items.filter(i => i.kind === k);
  const attention = needsAttention(items);
  const broken = brokenSources(data.sources).filter(s => (!agent || s.agent === agent) && (!query || s.label.toLowerCase().includes(query)) && !kind && !health);
  const counts = summarize(data.agents.length, data.items);
  const agentNames = [...new Set([...data.agents.map(a => a.name), ...data.items.map(i => i.agent)])].sort();

  const work = ofKind("work");
  const automations = ofKind("automation").sort(bySeverity);
  const skills = ofKind("skill").sort((a, b) => a.name.localeCompare(b.name));
  const workAgents = data.agents.filter(a => (!agent || a.name === agent) && (!kind || kind === "work") && (!filtering || !!agent || work.some(i => i.agent === a.name)));

  return (
    <div className="wrap">
      {header}

      <main className={styles.page}>
        <ul className={styles.counts} aria-label="Summary">
          {([
            ["Agents", counts.agents], ["Skills", counts.skills], ["Automations", counts.automations], ["Running", counts.running],
            ["Failing", counts.failing], ["Stale / overdue", counts.overdue], ["Disabled", counts.disabled], ["Unknown", counts.unknown],
          ] as const).map(([label, n]) => (
            <li key={label} className={`card ${label === "Failing" && n ? styles.alarm : ""}`}><strong>{n}</strong><span>{label}</span></li>
          ))}
        </ul>

        <div className={styles.filters} role="search">
          <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search" aria-label="Search" />
          <select value={agent} onChange={e => setAgent(e.target.value)} aria-label="Agent or profile">
            <option value="">All agents</option>
            {agentNames.map(a => <option key={a}>{a}</option>)}
          </select>
          <select value={kind} onChange={e => setKind(e.target.value)} aria-label="Type">
            <option value="">All types</option>
            <option value="work">Work</option>
            <option value="automation">Automations</option>
            <option value="skill">Skills</option>
          </select>
          <select value={health} onChange={e => setHealth(e.target.value)} aria-label="Health">
            <option value="">All statuses</option>
            {Object.entries(HEALTH).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>

        {filtering && !items.length && !broken.length && <p className="card" role="status">Nothing matches these filters.</p>}

        <section className="card">
          <h2>Needs attention</h2>
          {!attention.length && !broken.length
            ? <p className="sub">Nothing observed is failing, overdue, stale or drifted. Unknown items are not confirmed healthy.</p>
            : (
              <>
                {broken.length > 0 && (
                  <ul className={styles.list}>
                    {broken.map(s => (
                      <li key={s.id} className={styles.source}>
                        <Badge health={s.state === "stale" ? "warning" : "failing"} label={s.state === "stale" ? "Stale" : "Failed"} />
                        <span className={styles.main}><span className={styles.name}>{s.label}</span><span className={styles.line}>{s.detail} · checked {ago(s.checkedAt)}</span></span>
                      </li>
                    ))}
                  </ul>
                )}
                <Rows items={attention} sources={sources} />
              </>
            )}
        </section>

        {workAgents.length > 0 && (
          <section className="card">
            <h2>{KINDS.work}</h2>
            <p className="sub">Read-only. Linear stays the queue: <a href={LINEAR_URL} target="_blank" rel="noreferrer">open Linear</a>.</p>
            <div className={styles.agents}>
              {workAgents.map(a => {
                const mine = work.filter(i => i.agent === a.name).sort((x, y) => recency(y) - recency(x));
                const active = mine.filter(i => i.type !== "Command Center run" && i.health !== "healthy");
                const history = mine.filter(i => !active.includes(i));
                return (
                  <div key={a.name} className={styles.agent}>
                    <h3>{a.name}</h3>
                    {a.note && <p className={styles.line}>{a.note}</p>}
                    {!a.workObservable && <p className={styles.line}>Current work: not observable yet</p>}
                    {a.workObservable && !active.length && <p className={styles.line}>No active work seen{history.length ? ". Last:" : "."}</p>}
                    <Rows items={active.length ? active : history.slice(0, 1)} sources={sources} />
                    {history.length > (active.length ? 0 : 1) && (
                      <details className={styles.more}>
                        <summary>Earlier runs</summary>
                        <Rows items={history.slice(active.length ? 0 : 1)} sources={sources} />
                      </details>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {(!kind || kind === "automation") && (!filtering || automations.length > 0) && (
          <section className="card">
            <h2>{KINDS.automation}</h2>
            {automations.length ? <Rows items={automations} sources={sources} /> : <p className="sub">No scheduled automations found. See Sources below for what was checked.</p>}
          </section>
        )}

        {(!kind || kind === "skill") && (!filtering || skills.length > 0) && (
          <section className="card">
            <h2>{KINDS.skill}</h2>
            {skills.length ? byAgent(skills).map(([name, group]) => (
              <details key={`${name}:${filtering}`} className={styles.group} open={filtering}>
                <summary><h3>{name}</h3><span className={styles.line}>{group.length} skills{group.some(i => i.health !== "healthy") ? ` · ${group.filter(i => i.health !== "healthy").length} flagged` : ""}</span></summary>
                <Rows items={group} sources={sources} />
              </details>
            )) : <p className="sub">No skills found. See Sources below for what was checked.</p>}
          </section>
        )}

        <section className="card">
          <h2>Sources</h2>
          <p className="sub">What was checked, and how fresh it is.</p>
          <ul className={styles.sources}>
            {data.sources.filter(s => !agent || !s.agent || s.agent === agent).map(s => (
              <li key={s.id}>
                <Badge
                  health={s.state === "ok" ? "healthy" : s.state === "stale" ? "warning" : s.state === "error" ? "failing" : "unknown"}
                  label={s.state === "ok" ? "OK" : s.state === "stale" ? "Stale" : s.state === "error" ? "Failed" : "Not found"}
                />
                <span className={styles.main}>
                  <span className={styles.name}>{s.label}</span>
                  <span className={styles.line}>{[s.detail, `checked ${ago(s.checkedAt)}`, s.dataAt ? `data from ${whenAgo(s.dataAt)}` : null].filter(Boolean).join(" · ")}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}
