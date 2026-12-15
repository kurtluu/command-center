"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AGENTS, APP_STATUSES, compareWeekCards, localDate, PRIORITIES, type Board, type Card, type CardEdits, type Column, type NewCard, type Priority, type Project } from "@/lib/board-shared";
import CardActivity from "./CardActivity";
import { ago, useTheme, useUrlParam, ViewSwitch } from "./shell";

// One Kanban for Notion tasks, applications and agent cards. Filters: an area, a project, Agents or Applications.
// Tasks and agent cards drag between columns (or move from the card's details); applications change status
// from a dropdown, since a column alone can't say "Recruiter Screen" vs "HM Interview".

type Filter = { kind: "all" } | { kind: "area"; value: string } | { kind: "project"; value: string } | { kind: "agents" } | { kind: "apps" };
const parseFilter = (s: string | null): Filter => {
  if (!s) return { kind: "all" };
  if (s === "agents" || s === "apps") return { kind: s };
  const [k, ...v] = s.split(":");
  return k === "area" || k === "project" ? { kind: k, value: v.join(":") } : { kind: "all" };
};
const byRecent = (a: Card, b: Card) => a.sort - b.sort;

function dueTag(c: Card) {
  if (!c.due) return null;
  const [, m, d] = c.due.split("-").map(Number);
  const today = localDate();
  if (c.column !== "done" && c.due < today) return { label: `Overdue · ${m}/${d}`, state: "overdue" };
  if (c.column !== "done" && c.due === today) return { label: "Due today", state: "today" };
  return { label: `Due ${m}/${d}`, state: "" };
}

const filterKey = (f: Filter) => (f.kind === "area" || f.kind === "project" ? `${f.kind}:${f.value}` : f.kind === "all" ? null : f.kind);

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

async function writeBoard(url: string, body: unknown, method = "POST") {
  const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || res.statusText);
}

export default function BoardView() {
  const { data, setData, error, setError, load } = useBoard();
  const [theme, toggleTheme] = useTheme();
  const [f, setF] = useUrlParam("f");
  const filter = parseFilter(f);
  const setFilter = (x: Filter) => setF(filterKey(x));
  const [open, setOpen] = useState<string | null>(null);
  const [editor, setEditor] = useState<"new" | Card | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Card | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<Column | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (pendingDelete) return;
      const tag = (e.target as HTMLElement).tagName;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || e.metaKey || e.ctrlKey) return;
      if (e.key === "w") window.location.href = "/";
      if (e.key === "d") window.location.href = "/day";
      if (e.key === "n") { e.preventDefault(); setEditor("new"); } // keep the "n" out of the new title box
      if (e.key === "Escape") { setEditor(null); setOpen(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pendingDelete]);

  const projects = useMemo(() => new Map((data?.projects ?? []).map(p => [p.id, p])), [data]);
  const areaColor = useMemo(() => new Map((data?.areas ?? []).map(a => [a.name, a.color])), [data]);
  const colorOf = (c: Card) => (c.projectId && projects.get(c.projectId)?.color) || (c.area && areaColor.get(c.area)) || "var(--ink-3)";

  const visible = useMemo(() => (data?.cards ?? []).filter(c => {
    switch (filter.kind) {
      case "all": return true;
      case "agents": return c.source === "agent";
      case "apps": return c.source === "app";
      case "area": return c.area === filter.value || (filter.value === "Unsorted" && !c.area);
      case "project": return c.projectId === filter.value;
    }
  }), [data, filter]);

  if (!data) return <div className="skeleton">{error ? `Couldn't load the board: ${error}` : "Loading your board…"}</div>;

  const open_ = data.cards.filter(c => c.column !== "done");
  const count = (pred: (c: Card) => boolean) => open_.filter(pred).length;
  const unsorted = count(c => !c.area);
  const chipProjects = data.projects.filter(p => p.active && (filter.kind !== "area" || p.area === filter.value));
  const filterArea = filter.kind === "area" ? filter.value : filter.kind === "project" ? projects.get(filter.value)?.area ?? null : null;
  const filterProject = filter.kind === "project" ? filter.value : null;

  // Optimistic move: show it now, write it, then reload whatever the source says.
  const move = async (card: Card, column: Column) => {
    if (card.column === column || card.source === "app") return;
    setData({ ...data, cards: data.cards.map(c => (c.id === card.id ? { ...c, column, sort: -Date.now() } : c)) });
    try { await writeBoard("/api/board/move", { id: card.id, column }); } catch (e) { setError((e as Error).message); }
    load();
  };
  const setAppStatus = async (card: Card, status: string) => {
    try { await writeBoard("/api/board/move", { id: card.id, appStatus: status }); } catch (e) { setError((e as Error).message); }
    load();
  };
  const remove = async (id: string) => {
    setPendingDelete(null);
    setOpen(null);
    setEditor(e => (e && e !== "new" && e.id === id ? null : e));
    const card = data.cards.find(c => c.id === id);
    if (!card) return;
    setData(board => board && { ...board, cards: board.cards.filter(c => c.id !== id) });
    try {
      await writeBoard("/api/board/delete", { id });
    } catch (e) {
      setData(board => board && !board.cards.some(c => c.id === id) ? { ...board, cards: [...board.cards, card] } : board);
      await load();
      setError((e as Error).message);
      return;
    }
    load();
  };
  const run = async (card: Card) => {
    setData({ ...data, cards: data.cards.map(c => (c.id === card.id ? { ...c, status: "Running", column: "doing", meta: "Agent running…" } : c)) });
    try { await writeBoard("/api/board/run", { id: card.id }); } catch (e) { setError((e as Error).message); }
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

      {data.source === "sample" && <div className="banner board-banner">Sample cards. Connect Notion to see your real board: set <code>NOTION_TOKEN</code> in <code>.env.local</code> and share To-Do&apos;s Kanban and Projects with the integration. Changes here only last until the server restarts.</div>}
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
        <button className="primary add-btn" onClick={() => setEditor("new")} title="New card (n)">+ New card</button>
      </div>
      {chipProjects.length > 0 && (
        <div className="chips sub-chips" role="toolbar" aria-label="Projects">
          {chipProjects.map(p => (
            <Chip key={p.id} small on={filter.kind === "project" && filter.value === p.id} color={p.color} label={p.name} n={count(c => c.projectId === p.id)}
              onClick={() => setFilter(filter.kind === "project" && filter.value === p.id ? (p.area ? { kind: "area", value: p.area } : { kind: "all" }) : { kind: "project", value: p.id })} />
          ))}
        </div>
      )}

      {editor && <CardForm key={editor === "new" ? "new" : editor.id} card={editor === "new" ? undefined : editor}
        projects={data.projects} areas={data.areas.map(a => a.name)} area={filterArea} projectId={filterProject}
        agentDefault={filter.kind === "agents"} onClose={() => setEditor(null)}
        onCreate={async c => { await writeBoard("/api/board", c); setEditor(null); load(); }}
        onEdit={async (id, edits) => { await writeBoard("/api/board", { id, ...edits }, "PATCH"); setEditor(null); load(); }} />}

      {pendingDelete && <DeleteConfirmation card={pendingDelete} onCancel={() => setPendingDelete(null)} onConfirm={() => remove(pendingDelete.id)} />}

      <div className="board">
        {data.columns.map(col => {
          const cards = visible.filter(c => c.column === col.id).sort(col.id === "week" ? compareWeekCards : byRecent);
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
                    open={open === c.id} onToggle={() => setOpen(o => (o === c.id ? null : c.id))}
                    onDragStart={() => setDragId(c.id)} onDragEnd={() => { setDragId(null); setOverCol(null); }}
                    onMove={col => move(c, col)} onAppStatus={s => setAppStatus(c, s)} onRun={() => run(c)} onEdit={() => setEditor(c)}
                    onDelete={() => setPendingDelete(c)} columns={data.columns} fetchedAt={data.fetchedAt} />
                ))}
                {cards.length === 0 && <div className="col-empty">{dragId ? "Drop here" : "Nothing here"}</div>}
              </div>
            </section>
          );
        })}
      </div>
      <div className="foot">Tasks live in Notion and applications in your Job Search Tracker. Changes here write back to them. Drag a card, or open it to move or edit it · n = new card</div>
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

function CardView({ card: c, color, project, open, onToggle, onDragStart, onDragEnd, onMove, onAppStatus, onRun, onEdit, onDelete, columns, fetchedAt }: {
  card: Card; color: string; project?: Project; open: boolean; onToggle: () => void; onDragStart: () => void; onDragEnd: () => void;
  onMove: (c: Column) => void; onAppStatus: (s: string) => void; onRun: () => void; onEdit: () => void; onDelete: () => void; columns: Board["columns"]; fetchedAt: number;
}) {
  const [result, setResult] = useState<string | null>(null);
  const draggable = c.source !== "app";
  const running = c.status === "Running";
  const due = dueTag(c);
  const showResult = async () => {
    const res = await fetch(`/api/board/result?id=${encodeURIComponent(c.id)}`);
    const json = await res.json();
    setResult(res.ok ? json.text : c.result || json.error);
  };
  return (
    <article className={`kcard ${open ? "open" : ""} ${running ? "running" : ""}`} draggable={draggable}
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
          {c.priority && <span className={`ktag prio-${c.priority.toLowerCase()}`} title="Priority">{c.priority}</span>}
          {due && <span className={`ktag due ${due.state}`} title={`Due ${c.due}`}>{due.label}</span>}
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
            {c.source !== "app" && <button className="ghost" disabled={running} onClick={onEdit}>Edit card</button>}
            {c.source === "agent" && c.agent !== "Emmy" && (c.result || c.status === "Needs review") && !result && <button className="ghost" onClick={showResult}>Full result</button>}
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
            {c.source !== "app" && <button className="ghost danger" disabled={running} onClick={onDelete}>Delete</button>}
          </div>
          <CardActivity id={c.id} fetchedAt={fetchedAt} />
        </div>
      )}
    </article>
  );
}

function DeleteConfirmation({ card, onCancel, onConfirm }: { card: Card; onCancel: () => void; onConfirm: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog ref={dialog} className="delete-dialog" role="alertdialog" aria-labelledby="delete-title" aria-describedby="delete-card-title"
      onCancel={e => { e.preventDefault(); e.currentTarget.close(); onCancel(); }}
      onClick={e => {
        if (e.target !== e.currentTarget) return;
        const { left, top, right, bottom } = e.currentTarget.getBoundingClientRect();
        if (e.clientX < left || e.clientX > right || e.clientY < top || e.clientY > bottom) {
          e.currentTarget.close();
          onCancel();
        }
      }}>
      <h2 id="delete-title">Are you sure you want to delete?</h2>
      <p id="delete-card-title">{card.title}</p>
      <div className="delete-actions">
        <button className="ghost" onClick={() => { dialog.current?.close(); onCancel(); }}>No</button>
        <button className="ghost danger" onClick={() => { dialog.current?.close(); onConfirm(); }}>Yes</button>
      </div>
    </dialog>
  );
}

function CardForm({ card, projects, areas, area, projectId, agentDefault, onClose, onCreate, onEdit }: {
  card?: Card; projects: Project[]; areas: string[]; area: string | null; projectId: string | null; agentDefault: boolean;
  onClose: () => void; onCreate: (c: NewCard) => Promise<void>; onEdit: (id: string, edits: CardEdits) => Promise<void>;
}) {
  const originalTitle = card?.fullTitle ?? card?.title ?? "";
  const [title, setTitle] = useState(originalTitle);
  const [a, setA] = useState((card ? card.area : area) ?? "");
  const [p, setP] = useState((card ? card.projectId : projectId) ?? "");
  const [agent, setAgent] = useState<NonNullable<Card["agent"]> | "">(card ? card.agent ?? "" : agentDefault ? "Claude Code" : "");
  const [request, setRequest] = useState(card?.request ?? "");
  const [priority, setPriority] = useState<Priority | "">(card?.priority ?? "");
  const [due, setDue] = useState(card?.due ?? "");
  const [column, setColumn] = useState<Column>("backlog");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const pickable = projects.filter(x => x.id === p || (x.active && (!a || x.area === a)));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      if (card) {
        const edits: CardEdits = {};
        if (title.trim() !== originalTitle.trim()) edits.title = title;
        if (a !== (card.area ?? "") || (!p && card.projectId)) edits.area = a || null;
        if (p !== (card.projectId ?? "")) edits.projectId = p || null;
        if (agent !== (card.agent ?? "")) edits.agent = agent || null;
        if (request.trim() !== (card.request ?? "").trim()) edits.request = request;
        if (priority !== (card.priority ?? "")) edits.priority = priority || null;
        if (due !== (card.due ?? "")) edits.due = due || null;
        if (Object.keys(edits).length) await onEdit(card.id, edits);
        else onClose();
      } else {
        await onCreate({ title, area: a || null, projectId: p || null, agent: agent || null, request: agent ? request : "", column, priority: priority || null, due: due || null });
      }
    }
    catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <form className="card newcard" onSubmit={submit} aria-label={card ? "Edit card" : "New card"}>
      {card && <strong>Edit card</strong>}
      {card?.fullTitle
        ? <textarea autoFocus className="nc-title" aria-label="Title" value={title} onChange={e => setTitle(e.target.value)} rows={2} />
        : <input autoFocus className="nc-title" aria-label="Title" placeholder={agent ? "What should the agent do? (short title)" : card ? "Card title" : "New card"} value={title} onChange={e => setTitle(e.target.value)} />}
      <div className="nc-row">
        <label>Area <select value={a} onChange={e => { setA(e.target.value); setP(""); }}><option value="">None</option>{a && !areas.includes(a) && <option>{a}</option>}{areas.map(x => <option key={x}>{x}</option>)}</select></label>
        <label>Project <select value={p} onChange={e => { setP(e.target.value); const pr = projects.find(x => x.id === e.target.value); if (pr?.area) setA(pr.area); }}><option value="">None</option>{p && !projects.some(x => x.id === p) && <option value={p}>Current project</option>}{pickable.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>Agent <select value={agent} onChange={e => setAgent(AGENTS.find(x => x === e.target.value) ?? "")}><option value="">None (it&apos;s mine)</option>{agent && !AGENTS.includes(agent) && <option>{agent}</option>}{AGENTS.map(x => <option key={x}>{x}</option>)}</select></label>
        <label>Priority <select value={priority} onChange={e => setPriority(PRIORITIES.find(x => x === e.target.value) ?? "")}><option value="">None</option>{PRIORITIES.map(x => <option key={x}>{x}</option>)}</select></label>
        <label>Due <input type="date" value={due} onChange={e => setDue(e.target.value)} /></label>
        {!card && <label>Column <select value={column} onChange={e => setColumn(e.target.value as Column)}><option value="backlog">Backlog</option><option value="week">This week</option><option value="doing">In progress</option></select></label>}
      </div>
      {(agent || card?.request) && <textarea aria-label="Request" placeholder="Details for the agent: what to find or make, and where to save it. It starts only when you press Run." value={request} onChange={e => setRequest(e.target.value)} rows={3} />}
      {err && <div className="sub" role="alert" style={{ color: "var(--critical)" }}>{err}</div>}
      <div className="nc-actions">
        <button className="primary" disabled={busy || !title.trim()}>{card ? (busy ? "Saving…" : "Save changes") : (busy ? "Adding…" : "Add card")}</button>
        <button type="button" className="ghost" disabled={busy} onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}
