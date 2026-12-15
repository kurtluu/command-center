"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { findBoardCards, type CardScope } from "@/lib/board-search";
import { APP_STATUSES, type Board, type Card, type Column, type Project } from "@/lib/board-shared";
import BoardJump from "./BoardJump";
import searchStyles from "./BoardSearch.module.css";
import { ago, useTheme, useUrlParam, ViewSwitch } from "./shell";

// One Kanban for Notion tasks, applications and agent cards. Filters: an area, a project, Agents or Applications.
// Tasks and agent cards drag between columns (or move from the card's details); applications change status
// from a dropdown, since a column alone can't say "Recruiter Screen" vs "HM Interview".

const parseFilter = (s: string | null): CardScope => {
  if (!s) return { kind: "all" };
  if (s === "agents" || s === "apps") return { kind: s };
  const [k, ...v] = s.split(":");
  return k === "area" || k === "project" ? { kind: k, value: v.join(":") } : { kind: "all" };
};
const filterKey = (f: CardScope) => (f.kind === "area" || f.kind === "project" ? `${f.kind}:${f.value}` : f.kind === "all" ? null : f.kind);

function useBoard() {
  const [data, setData] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/board", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || res.statusText);
      setData(json); setError(null);
    } catch (e) { setError((e as Error).message); }
  }, []);
  const anyRunning = data?.cards.some(c => c.status === "Running") ?? false;
  useEffect(() => {
    const first = setTimeout(load, 0);
    const id = setInterval(load, anyRunning ? 5_000 : 60_000); // poll fast only while an agent is running
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => { clearTimeout(first); clearInterval(id); window.removeEventListener("focus", onFocus); };
  }, [load, anyRunning]);
  return { data, setData, error, setError, load };
}

async function post(url: string, body: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || res.statusText);
}

export default function BoardView() {
  const { data, setData, error, setError, load } = useBoard();
  const [theme, toggleTheme] = useTheme();
  const [f, setF] = useUrlParam("f");
  const filter = useMemo(() => parseFilter(f), [f]);
  const setFilter = (x: CardScope) => setF(filterKey(x));
  const [query, setQuery] = useState("");
  const [column, setColumn] = useState<Column | "">("");
  const [jumpOpen, setJumpOpen] = useState(false);
  const [jumpTarget, setJumpTarget] = useState<{ id: string } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<Column | null>(null);

  const boardReady = !!data;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || jumpOpen) return;
      const editing = e.target instanceof HTMLElement &&
        (e.target.isContentEditable || e.target.closest("input, textarea, select"));
      if (boardReady && !editing && e.key === "/" && !e.altKey && !e.metaKey && !e.ctrlKey) {
        e.preventDefault(); setJumpOpen(true); return;
      }
      if (editing || e.metaKey || e.ctrlKey) return;
      if (e.key === "w") window.location.href = "/";
      if (e.key === "d") window.location.href = "/day";
      if (e.key === "n") { e.preventDefault(); setAdding(true); } // keep the "n" out of the new title box
      if (e.key === "Escape") { setAdding(false); setOpen(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [boardReady, jumpOpen]);

  useEffect(() => {
    if (!jumpTarget) return;
    const card = document.getElementById(`board-card-${jumpTarget.id}`);
    const heading = card?.querySelector<HTMLButtonElement>(".kmain");
    const scrollTarget = heading ?? card;
    scrollTarget?.scrollIntoView({ block: "nearest", inline: "nearest" });
    heading?.focus({ preventScroll: true });
  }, [jumpTarget]);

  const projects = useMemo(() => new Map((data?.projects ?? []).map(p => [p.id, p])), [data]);
  const areaColor = useMemo(() => new Map((data?.areas ?? []).map(a => [a.name, a.color])), [data]);
  const colorOf = (c: Card) => (c.projectId && projects.get(c.projectId)?.color) || (c.area && areaColor.get(c.area)) || "var(--ink-3)";

  const visible = useMemo(() => findBoardCards(data?.cards ?? [], projects, query, filter, column),
    [data, projects, query, filter, column]);

  if (!data) return <div className="skeleton">{error ? `Couldn't load the board: ${error}` : "Loading your board…"}</div>;

  const open_ = data.cards.filter(c => c.column !== "done");
  const count = (pred: (c: Card) => boolean) => open_.filter(pred).length;
  const unsorted = count(c => !c.area);
  const chipProjects = data.projects.filter(p => p.active && (filter.kind !== "area" || p.area === filter.value));
  const filterArea = filter.kind === "area" ? filter.value : filter.kind === "project" ? projects.get(filter.value)?.area ?? null : null;
  const filterProject = filter.kind === "project" ? filter.value : null;
  const filtering = !!(query.trim() || column || filter.kind !== "all");
  const clearSearch = () => { setQuery(""); setColumn(""); setFilter({ kind: "all" }); };
  const jumpTo = (card: Card) => {
    if (!visible.some(c => c.id === card.id)) clearSearch();
    setJumpOpen(false);
    setOpen(card.id);
    setJumpTarget({ id: card.id });
  };

  // Optimistic move: show it now, write it, then reload whatever the source says.
  const move = async (card: Card, column: Column) => {
    if (card.column === column || card.source === "app") return;
    setData({ ...data, cards: data.cards.map(c => (c.id === card.id ? { ...c, column, sort: -Date.now() } : c)) });
    try { await post("/api/board/move", { id: card.id, column }); } catch (e) { setError((e as Error).message); }
    load();
  };
  const setAppStatus = async (card: Card, status: string) => {
    try { await post("/api/board/move", { id: card.id, appStatus: status }); } catch (e) { setError((e as Error).message); }
    load();
  };
  const run = async (card: Card) => {
    setData({ ...data, cards: data.cards.map(c => (c.id === card.id ? { ...c, status: "Running", column: "doing", meta: "Agent running…" } : c)) });
    try { await post("/api/board/run", { id: card.id }); } catch (e) { setError((e as Error).message); }
    load();
  };

  return (
    <div className="wrap">
      <header className="top">
        <h1>Command Center</h1>
        <ViewSwitch view="board" />
        <span className="meta">{open_.length} open cards</span>
        <span className="spacer" />
        <span className={`pill ${error ? "err" : data.source === "sample" ? "warn" : ""}`}>
          <span className="dot" />
          {error ? `Error · ${error}` : data.source === "notion" ? `Notion synced · ${ago(data.fetchedAt)}` : "Sample board"}
        </span>
        <button className="ghost" onClick={toggleTheme}>{theme === "dark" ? "Light" : "Dark"} mode</button>
      </header>

      {data.source === "sample" && <div className="banner board-banner">Sample cards. Connect Notion to see your real board: set <code>NOTION_TOKEN</code> in <code>.env.local</code> and share To-Do&apos;s Kanban and Projects with the integration. Moves here only last until the server restarts.</div>}
      {data.warnings.map(w => <div key={w} className="banner board-banner">{w}</div>)}

      <div className="chips" role="toolbar" aria-label="Filter">
        <Chip on={filter.kind === "all"} onClick={() => setFilter({ kind: "all" })} label="All" n={open_.length} />
        {data.areas.map(a => (
          <Chip key={a.name} on={filter.kind === "area" && filter.value === a.name} color={a.color} label={a.name} n={count(c => c.area === a.name)}
            onClick={() => setFilter({ kind: "area", value: a.name })} />
        ))}
        {unsorted > 0 && <Chip on={filter.kind === "area" && filter.value === "Unsorted"} label="No area" n={unsorted} onClick={() => setFilter({ kind: "area", value: "Unsorted" })} />}
        <span className="chip-sep" />
        <Chip on={filter.kind === "agents"} label="Agents" n={count(c => c.source === "agent")} onClick={() => setFilter({ kind: "agents" })} />
        <Chip on={filter.kind === "apps"} label="Applications" n={count(c => c.source === "app")} onClick={() => setFilter({ kind: "apps" })} />
        <span className="spacer" />
        <button className="primary add-btn" onClick={() => setAdding(true)} title="New card (n)">+ New card</button>
      </div>
      {chipProjects.length > 0 && (
        <div className="chips sub-chips" role="toolbar" aria-label="Projects">
          {chipProjects.map(p => (
            <Chip key={p.id} small on={filter.kind === "project" && filter.value === p.id} color={p.color} label={p.name} n={count(c => c.projectId === p.id)}
              onClick={() => setFilter(filter.kind === "project" && filter.value === p.id ? (p.area ? { kind: "area", value: p.area } : { kind: "all" }) : { kind: "project", value: p.id })} />
          ))}
        </div>
      )}

      <div className={searchStyles.controls} role="search" aria-label="Board cards">
        <input type="search" aria-label="Search board cards" placeholder="Search board cards…"
          value={query} onChange={e => setQuery(e.target.value)} />
        <select aria-label="Filter cards by column" value={column} onChange={e => setColumn(e.target.value as Column | "")}>
          <option value="">All columns</option>
          {data.columns.map(col => <option key={col.id} value={col.id}>{col.name}</option>)}
        </select>
        {filtering && <button className="ghost" onClick={clearSearch}>Clear filters</button>}
        <span className="spacer" />
        <button className="ghost" aria-haspopup="dialog" aria-keyshortcuts="/" onClick={() => setJumpOpen(true)}>
          Jump to card <kbd>/</kbd>
        </button>
      </div>
      {filtering && <p className={searchStyles.summary} role="status">
        {visible.length ? `${visible.length} of ${data.cards.length} cards` : "No matching cards."}
      </p>}
      {jumpOpen && <BoardJump cards={data.cards} columns={data.columns} projects={projects}
        onClose={() => setJumpOpen(false)} onJump={jumpTo} />}

      {adding && <NewCardForm projects={data.projects} areas={data.areas.map(a => a.name)} area={filterArea} projectId={filterProject}
        agentDefault={filter.kind === "agents"} onClose={() => setAdding(false)}
        onCreate={async c => { await post("/api/board", c); setAdding(false); load(); }} />}

      <div className="board">
        {data.columns.map(col => {
          const cards = visible.filter(c => c.column === col.id).sort((a, b) => a.sort - b.sort);
          return (
            <section key={col.id} className={`col ${overCol === col.id && dragId ? "over" : ""}`}
              onDragOver={e => { if (dragId) { e.preventDefault(); setOverCol(col.id); } }}
              onDragLeave={() => setOverCol(o => (o === col.id ? null : o))}
              onDrop={e => {
                e.preventDefault(); setOverCol(null);
                const card = data.cards.find(c => c.id === dragId);
                setDragId(null);
                if (card) move(card, col.id);
              }}>
              <h3>{col.name} <span>{cards.length}</span></h3>
              <div className="col-cards">
                {cards.map(c => (
                  <CardView key={c.id} card={c} color={colorOf(c)} project={c.projectId ? projects.get(c.projectId) : undefined}
                    open={open === c.id} highlight={open === c.id && jumpTarget?.id === c.id}
                    onToggle={() => { setJumpTarget(null); setOpen(o => (o === c.id ? null : c.id)); }}
                    onDragStart={() => setDragId(c.id)} onDragEnd={() => { setDragId(null); setOverCol(null); }}
                    onMove={col => move(c, col)} onAppStatus={s => setAppStatus(c, s)} onRun={() => run(c)}
                    columns={data.columns} />
                ))}
                {cards.length === 0 && <div className="col-empty">{dragId ? "Drop here" : "Nothing here"}</div>}
              </div>
            </section>
          );
        })}
      </div>
      <div className="foot">Tasks live in Notion and applications in your Job Search Tracker. Moves here write back to them. Drag a card, or open it to move it · n = new card</div>
    </div>
  );
}

function Chip({ on, onClick, label, n, color, small }: { on: boolean; onClick: () => void; label: string; n?: number; color?: string; small?: boolean }) {
  return (
    <button className={`chip ${on ? "on" : ""} ${small ? "small" : ""}`} onClick={onClick} aria-pressed={on}>
      {color && <span className="chip-dot" style={{ background: color }} />}{label}{n !== undefined && <span className="chip-n">{n}</span>}
    </button>
  );
}

function CardView({ card: c, color, project, open, highlight, onToggle, onDragStart, onDragEnd, onMove, onAppStatus, onRun, columns }: {
  card: Card; color: string; project?: Project; open: boolean; highlight: boolean; onToggle: () => void; onDragStart: () => void; onDragEnd: () => void;
  onMove: (c: Column) => void; onAppStatus: (s: string) => void; onRun: () => void; columns: Board["columns"];
}) {
  const [result, setResult] = useState<string | null>(null);
  const draggable = c.source !== "app";
  const running = c.status === "Running";
  const showResult = async () => {
    const res = await fetch(`/api/board/result?id=${encodeURIComponent(c.id)}`);
    const json = await res.json();
    setResult(res.ok ? json.text : c.result || json.error);
  };
  return (
    <article id={`board-card-${c.id}`} className={`kcard ${open ? "open" : ""} ${running ? "running" : ""} ${highlight ? searchStyles.target : ""}`} draggable={draggable}
      onDragStart={e => { e.dataTransfer.setData("text/plain", c.id); e.dataTransfer.effectAllowed = "move"; onDragStart(); }} onDragEnd={onDragEnd}>
      <div className="kbar" style={{ background: color }} />
      <button className="kmain" onClick={onToggle} aria-expanded={open}>
        <div className="kt">{c.title}</div>
        {c.subtitle && <div className="ks">{c.subtitle}</div>}
        <div className="ktags">
          {project && <span className="ktag" style={{ color: project.color, borderColor: `color-mix(in srgb, ${project.color} 45%, transparent)` }}>{project.name}</span>}
          {!project && c.area && c.source !== "app" && <span className="ktag">{c.area}</span>}
          {c.agent && <span className="ktag agent">{running ? "⟳ " : "⚙ "}{c.agent}</span>}
          {c.source === "app" && <span className="ktag app">{c.status}</span>}
        </div>
        {c.meta && <div className="km">{c.meta}</div>}
      </button>
      {open && (
        <div className="kdetail">
          {c.request && <p className="kreq"><b>Request</b><br />{c.request}</p>}
          {c.notes && <p className="kreq">{c.notes}</p>}
          {c.result && !result && <p className="kres"><b>Result</b><br />{c.result.length > 400 ? `${c.result.slice(0, 400)}…` : c.result}</p>}
          {result && <pre className="kfull">{result}</pre>}
          <div className="kactions">
            {c.source === "agent" && <button className="primary" disabled={running} onClick={onRun}>{running ? "Running…" : c.result ? "Run again" : "Run"}</button>}
            {c.source === "agent" && (c.result || c.status === "Needs review") && !result && <button className="ghost" onClick={showResult}>Full result</button>}
            {c.source === "app" ? (
              <label className="kselect">Status{" "}
                <select value={APP_STATUSES.includes(c.status) ? c.status : ""} onChange={e => onAppStatus(e.target.value)}>
                  {!APP_STATUSES.includes(c.status) && <option value="">{c.status}</option>}
                  {APP_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
            ) : (
              <label className="kselect">Move to{" "}
                <select value={c.column} onChange={e => onMove(e.target.value as Column)}>
                  {columns.map(col => <option key={col.id} value={col.id}>{col.name}</option>)}
                </select>
              </label>
            )}
            {c.url && c.url !== "#" && <a className="ghost-link" href={c.url} target="_blank" rel="noreferrer">Open in Notion ↗</a>}
          </div>
        </div>
      )}
    </article>
  );
}

function NewCardForm({ projects, areas, area, projectId, agentDefault, onClose, onCreate }: {
  projects: Project[]; areas: string[]; area: string | null; projectId: string | null; agentDefault: boolean;
  onClose: () => void; onCreate: (c: { title: string; area: string | null; projectId: string | null; agent: string | null; request: string; column: Column }) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [a, setA] = useState(area ?? "");
  const [p, setP] = useState(projectId ?? "");
  const [agent, setAgent] = useState(agentDefault ? "Claude Code" : "");
  const [request, setRequest] = useState("");
  const [column, setColumn] = useState<Column>("backlog");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const pickable = projects.filter(x => x.active && (!a || x.area === a));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await onCreate({ title, area: a || null, projectId: p || null, agent: agent || null, request: agent ? request : "", column }); }
    catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <form className="card newcard" onSubmit={submit}>
      <input autoFocus className="nc-title" placeholder={agent ? "What should the agent do? (short title)" : "New card"} value={title} onChange={e => setTitle(e.target.value)} />
      <div className="nc-row">
        <label>Area <select value={a} onChange={e => { setA(e.target.value); setP(""); }}><option value="">None</option>{areas.map(x => <option key={x}>{x}</option>)}</select></label>
        <label>Project <select value={p} onChange={e => { setP(e.target.value); const pr = projects.find(x => x.id === e.target.value); if (pr?.area) setA(pr.area); }}><option value="">None</option>{pickable.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>Agent <select value={agent} onChange={e => setAgent(e.target.value)}><option value="">None (it&apos;s mine)</option><option>Claude Code</option><option>Hermes</option></select></label>
        <label>Column <select value={column} onChange={e => setColumn(e.target.value as Column)}><option value="backlog">Backlog</option><option value="week">This week</option><option value="doing">In progress</option></select></label>
      </div>
      {agent && <textarea placeholder="Details for the agent: what to find or make, and where to save it. It starts only when you press Run." value={request} onChange={e => setRequest(e.target.value)} rows={3} />}
      {err && <div className="sub" style={{ color: "var(--critical)" }}>{err}</div>}
      <div className="nc-actions">
        <button className="primary" disabled={busy || !title.trim()}>{busy ? "Adding…" : "Add card"}</button>
        <button type="button" className="ghost" onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}
