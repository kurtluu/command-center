"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import { boardSelection, bulkCardRequest, canBulkEdit, type BulkEdit } from "@/lib/board-bulk";
import type { BoardCommand } from "@/lib/board-commands";
import { sumPoints } from "@/lib/board-insights-shared";
import { filterKey, parseFilter, type CardScope } from "@/lib/board-search";
import { activeBlockers, AIFRED_JR, APP_STATUSES, COLUMNS, COMMENT_LIMIT, compareWeekCards, ESTIMATES, formatEstimate, imageFileError, isLinusWebhookAgent, localDate, normalizeAgent, NOTION_HEX, PRIORITIES, scheduleLabel, type Board, type Card, type CardEdits, type Column, type NewCard, type NewProject, type Priority, type Project } from "@/lib/board-shared";
import type { CardTemplate } from "@/lib/board-templates-shared";
import { cardLabels, emptyBoardMetadata, matchingBoardCards, type BoardFilters, type BoardLabel, type LabelChange } from "@/lib/board-views";
import { cardCycle, type CardCycle } from "@/lib/cycles";
import AgentResultDialog from "./AgentResultDialog";
import BoardBulkBar from "./BoardBulkBar";
import bulkStyles from "./BoardBulkBar.module.css";
import BoardCommandPalette from "./BoardCommandPalette";
import BoardCycles, { CardCycleTag } from "./BoardCycles";
import BoardInsights from "./BoardInsights";
import BoardJump from "./BoardJump";
import { CardLabelBadge, CardLabelEditor, SavedViewControls, useBoardMetadata } from "./BoardLabelsAndViews";
import BoardNotifications from "./BoardNotifications";
import BoardRunHistory from "./BoardRunHistory";
import BoardTemplatesDialog from "./BoardTemplatesDialog";
import searchStyles from "./BoardSearch.module.css";
import CardActivity from "./CardActivity";
import CardImages, { ImagePicker, ImagePreview, pastedImages, uploadCardImage } from "./CardImages";
import CardLinks from "./CardLinks";
import linkStyles from "./CardLinks.module.css";
import SplitCardDialog from "./SplitCardDialog";
import { ago, useTheme, useUrlParam, ViewSwitch } from "./shell";
import { TooltipProvider } from "./tooltip";
import { useBoardNotifications } from "./useBoardNotifications";
import { diffBoardNotifications } from "@/lib/board-notifications";

// One Kanban for Notion tasks, applications and agent cards. Filters: an area, a project, Agents or Applications.
// Tasks and agent cards drag between columns (or move from the card's details); applications change status
// from a dropdown, since a column alone can't say "Recruiter Screen" vs "HM Interview".

const emptyMetadata = emptyBoardMetadata();
const byRecent = (a: Card, b: Card) => a.sort - b.sort;
const pullStateLabels = { open: "Open", merged: "Merged", closed: "Closed" };
const projectSwatches = ["gray", "red", "orange", "brown", "yellow", "green", "blue", "purple", "pink"];

type DeleteTarget = { kind: "card"; card: Card } | { kind: "project"; project: Project } | { kind: "bulk" };

function dueTag(c: Card) {
  if (!c.due) return null;
  const [, m, d] = c.due.split("-").map(Number);
  const today = localDate();
  if (c.column !== "done" && c.due < today) return { label: `Overdue · ${m}/${d}`, state: "overdue" };
  if (c.column !== "done" && c.due === today) return { label: "Due today", state: "today" };
  return { label: `Due ${m}/${d}`, state: "" };
}

function useBoard() {
  const [data, setData] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { notices, addNotices, markRead } = useBoardNotifications();
  const previous = useRef<Board | null>(null);
  const request = useRef(0);
  const applied = useRef(0);
  const load = useCallback(async () => {
    const sequence = ++request.current;
    try {
      const res = await fetch("/api/board", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || res.statusText);
      if (sequence < applied.current) return;
      applied.current = sequence;
      addNotices(diffBoardNotifications(previous.current, json));
      previous.current = json;
      setData(json); setError(null);
    } catch (e) {
      if (sequence >= applied.current) setError((e as Error).message);
    }
  }, [addNotices]);
  const anyRunning = data?.cards.some(c => c.status === "Running") ?? false;
  useEffect(() => {
    const first = setTimeout(load, 0);
    const id = setInterval(load, anyRunning ? 5_000 : 60_000); // poll fast only while an agent is running
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => { clearTimeout(first); clearInterval(id); window.removeEventListener("focus", onFocus); };
  }, [load, anyRunning]);
  return { data, setData, error, setError, load, notices, markRead };
}

async function writeBoard<T = unknown>(url: string, body: unknown, method = "POST"): Promise<T> {
  const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || res.statusText);
  return json;
}

async function saveCardEdits(id: string, edits: CardEdits) {
  await writeBoard("/api/board", { id, ...edits }, "PATCH");
}

export default function BoardView() {
  const router = useRouter();
  const { data, setData, error, setError, load, notices, markRead } = useBoard();
  const { metadata, busy: metadataBusy, error: metadataError, update: updateMetadata } = useBoardMetadata();
  const [theme, toggleTheme] = useTheme();
  const [f, setF] = useUrlParam("f");
  const [viewParam, setViewParam] = useUrlParam("view");
  const insightsOpen = viewParam === "insights";
  const filter = useMemo(() => parseFilter(f), [f]);
  const setFilter = (x: CardScope) => setF(filterKey(x));
  const [query, setQuery] = useState("");
  const [column, setColumn] = useState<Column | "">("");
  const [labelId, setLabelId] = useState("");
  const [jumpOpen, setJumpOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [jumpTarget, setJumpTarget] = useState<{ id: string } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [resultCard, setResultCard] = useState<Card | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [templateDraft, setTemplateDraft] = useState<{ template: CardTemplate; key: number }>();
  const [editor, setEditor] = useState<"new" | Card | null>(null);
  const [splitTarget, setSplitTarget] = useState<Card | null>(null);
  const [addingProject, setAddingProject] = useState(false);
  const [colorProjectId, setColorProjectId] = useState<string | null>(null);
  const [draftProjectId, setDraftProjectId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<DeleteTarget | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<Column | null>(null);
  const [selection, select] = useReducer(boardSelection, new Set<string>());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkFeedback, setBulkFeedback] = useState<{ message: string; failed: boolean } | null>(null);

  const closeEditor = () => {
    setEditor(null);
    setDraftProjectId(null);
    setTemplateDraft(undefined);
  };

  const boardReady = !!data;
  const chipProjects = data?.projects.filter(p => (filter.kind === "project" && p.id === filter.value) ||
    (p.active && (filter.kind !== "area" || p.area === filter.value))) ?? [];
  const colorPickerOpen = chipProjects.some(p => p.id === colorProjectId);
  if (colorProjectId !== null && !colorPickerOpen) setColorProjectId(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || jumpOpen || pendingDelete || resultCard || colorPickerOpen || splitTarget || templatesOpen || (editor && editor !== "new")) return;
      if (boardReady && !e.altKey && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (!e.repeat) setPaletteOpen(current => !current);
        return;
      }
      if (paletteOpen) return;
      const editing = e.target instanceof HTMLElement &&
        (e.target.isContentEditable || e.target.closest("input, textarea, select"));
      if (boardReady && !editing && e.key === "/" && !e.altKey && !e.metaKey && !e.ctrlKey) {
        e.preventDefault(); setJumpOpen(true); return;
      }
      if (editing || e.metaKey || e.ctrlKey) return;
      if (e.key === "w") window.location.href = "/";
      if (e.key === "d") window.location.href = "/day";
      if (e.key === "n") { e.preventDefault(); setEditor("new"); } // keep the "n" out of the new title box
      if (e.key === "Escape") {
        if (addingProject) setAddingProject(false);
        else { closeEditor(); setOpen(null); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [boardReady, jumpOpen, paletteOpen, pendingDelete, resultCard, addingProject, colorPickerOpen, splitTarget, templatesOpen, editor]);

  useEffect(() => {
    if (!jumpTarget) return;
    const card = document.getElementById(`board-card-${jumpTarget.id}`);
    const heading = card?.querySelector<HTMLButtonElement>(".kmain");
    const scrollTarget = heading ?? card;
    scrollTarget?.scrollIntoView({ block: "nearest", inline: "nearest" });
    heading?.focus({ preventScroll: true });
  }, [jumpTarget]);

  const projects = useMemo(() => new Map((data?.projects ?? []).map(p => [p.id, p])), [data]);
  const cardsById = useMemo(() => new Map((data?.cards ?? []).map(c => [c.id, c])), [data]);
  const subCardsByParent = useMemo(() => {
    const map = new Map<string, Card[]>();
    for (const c of data?.cards ?? []) {
      if (!c.parentId) continue;
      const list = map.get(c.parentId);
      if (list) list.push(c);
      else map.set(c.parentId, [c]);
    }
    return map;
  }, [data]);
  const areaColor = useMemo(() => new Map((data?.areas ?? []).map(a => [a.name, a.color])), [data]);
  const colorOf = (c: Card) => (c.projectId && projects.get(c.projectId)?.color) || (c.area && areaColor.get(c.area)) || "var(--ink-3)";

  const filters = useMemo<BoardFilters>(() => ({ scope: filterKey(filter), query, column, labelId }), [filter, query, column, labelId]);
  const visible = useMemo(() => matchingBoardCards(data?.cards ?? [], projects, filters, metadata ?? emptyMetadata),
    [data, projects, filters, metadata]);
  const cycles = useMemo(() => new Map(data?.cards.map(c => [c.id, cardCycle(c, data.fetchedAt, data.timezone)])), [data]);

  if (!data) return <div className="skeleton">{error ? `Couldn't load the board: ${error}` : "Loading your board…"}</div>;

  const open_ = data.cards.filter(c => c.column !== "done");
  const count = (pred: (c: Card) => boolean) => open_.filter(pred).length;
  const unsorted = count(c => !c.area);
  const selectedProject = filter.kind === "project" ? projects.get(filter.value) : undefined;
  const filterArea = filter.kind === "area" ? filter.value : selectedProject?.area ?? null;
  const filterProject = filter.kind === "project" ? filter.value : null;
  const labels = (metadata ?? emptyMetadata).labels;
  const filtering = !!(query.trim() || column || labelId || filter.kind !== "all");
  const applyFilters = (next: BoardFilters) => {
    setF(next.scope); setQuery(next.query); setColumn(next.column); setLabelId(next.labelId);
  };
  const clearSearch = () => applyFilters({ scope: null, query: "", column: "", labelId: "" });
  const jumpTo = (card: Card) => {
    if (insightsOpen) setViewParam(null);
    if (!visible.some(c => c.id === card.id)) clearSearch();
    setJumpOpen(false);
    setOpen(card.id);
    setJumpTarget({ id: card.id });
  };
  const showScope = (scope: CardScope, column: Column | "" = "") => {
    if (column && insightsOpen) setViewParam(null);
    applyFilters({ scope: filterKey(scope), query: "", column, labelId: "" });
  };
  const selected = data.cards.filter(card => selection.has(card.id));
  const hiddenSelected = selected.length - visible.filter(card => selection.has(card.id)).length;
  const commands: BoardCommand[] = paletteOpen ? [
    { id: "new-card", label: "New card", detail: "Create", keywords: "add task issue", run: () => setEditor("new") },
    { id: "new-project", label: "New project", detail: "Create", run: () => setAddingProject(true) },
    { id: "week", label: "Go to Week", detail: "Navigate", run: () => router.push("/") },
    { id: "day", label: "Go to Day", detail: "Navigate", run: () => router.push("/day") },
    { id: "history", label: "Show run history", detail: "Board", run: () => setHistoryOpen(true) },
    { id: "all", label: "Clear board filters", detail: "Board", keywords: "show all cards", run: clearSearch },
    { id: "agents", label: "Show agent cards", detail: "Board filter", run: () => showScope({ kind: "agents" }) },
    { id: "apps", label: "Show applications", detail: "Board filter", run: () => showScope({ kind: "apps" }) },
    ...data.columns.map(col => ({
      id: `column:${col.id}`, label: `Show column: ${col.name}`, detail: "Board filter",
      run: () => showScope({ kind: "all" }, col.id),
    })),
    ...data.agentOptions.map(({ value }) => ({
      id: `agent:${value}`, label: `Filter by agent: ${value}`, detail: "Board filter",
      run: () => showScope({ kind: "agent", value }),
    })),
    ...data.projects.filter(p => p.active).map(p => ({
      id: `project:${p.id}`, label: `Filter by project: ${p.name}`, detail: p.area || "Board filter",
      run: () => showScope({ kind: "project", value: p.id }),
    })),
    ...data.cards.map(card => ({
      id: `card:${card.id}`, label: card.title,
      detail: ["Open card", data.columns.find(col => col.id === card.column)?.name,
        projects.get(card.projectId ?? "")?.name ?? card.area].filter(Boolean).join(" · "),
      keywords: [card.subtitle, card.agent, card.status].filter(Boolean).join(" "),
      run: () => jumpTo(card),
    })),
  ] : [];

  const applyBulk = async (edit: BulkEdit) => {
    if (bulkBusy || !selected.length) return;
    setPendingDelete(null);
    setBulkBusy(true);
    setBulkFeedback(null);
    let updated = 0;
    const complete: string[] = [];
    const errors: string[] = [];
    for (const card of selected) {
      try {
        if (!canBulkEdit(card)) throw new Error("This card is no longer available for bulk edits.");
        const request = bulkCardRequest(card, edit);
        if (request) {
          await writeBoard(request.url, request.body, request.method);
          updated++;
        }
        complete.push(card.id);
      } catch (error) {
        errors.push(`${card.title}: ${(error as Error).message}`);
      }
    }
    if (edit.kind === "delete") setOpen(current => current && complete.includes(current) ? null : current);
    select({ type: "remove", ids: complete });
    if (updated) await load();
    const result = updated ? `${updated} ${updated === 1 ? "card" : "cards"} ${edit.kind === "delete" ? "deleted" : "updated"}.` : "No cards changed.";
    setBulkFeedback({
      failed: errors.length > 0,
      message: errors.length ? `${result} ${errors.length} failed and stayed selected. ${errors[0]}` : result,
    });
    setBulkBusy(false);
  };

  // Optimistic move: show it now, write it, then reload whatever the source says.
  const move = async (card: Card, column: Column) => {
    if (card.column === column || card.source === "app") return;
    setData({ ...data, cards: data.cards.map(c => (c.id === card.id ? {
      ...c, column, sort: -Date.now(), completedAt: column === "done" ? new Date(data.fetchedAt).toISOString() : undefined,
    } : c)) });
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
    if (editor && editor !== "new" && editor.id === id) closeEditor();
    if (splitTarget?.id === id) setSplitTarget(null);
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
  const removeProject = async (project: Project) => {
    setPendingDelete(null);
    const { id, area } = project;
    const projectIndex = data.projects.findIndex(p => p.id === id);
    const linked = new Map(data.cards.filter(c => c.projectId === id).map(c => [c.id, c]));
    const fallback: CardScope = area ? { kind: "area", value: area } : { kind: "all" };
    setData(board => board && {
      ...board,
      projects: board.projects.filter(p => p.id !== id),
      cards: board.cards.map(c => c.projectId === id ? { ...c, projectId: null, area: c.area ?? area } : c),
    });
    setFilter(fallback);
    if (draftProjectId === id) setDraftProjectId(null);
    try {
      await writeBoard("/api/board/projects", { id }, "DELETE");
    } catch (e) {
      setData(board => {
        if (!board) return board;
        const projects = [...board.projects];
        if (!projects.some(p => p.id === id)) projects.splice(projectIndex, 0, project);
        return {
          ...board,
          projects,
          cards: board.cards.map(c => {
            const original = linked.get(c.id);
            return original && c.projectId === null ? { ...c, projectId: id, area: original.area } : c;
          }),
        };
      });
      setF(current => current === filterKey(fallback) ? filterKey({ kind: "project", value: id }) : current);
      if (draftProjectId === id) setDraftProjectId(current => current ?? id);
      setError((e as Error).message);
      return;
    }
    load();
  };
  const run = async (card: Card, followUp?: string) => {
    if (followUp === undefined) {
      setData({ ...data, cards: data.cards.map(c => (c.id === card.id ? { ...c, status: "Running", column: "doing", meta: "Agent running…" } : c)) });
    }
    try { await writeBoard("/api/board/run", { id: card.id, followUp }); }
    catch (e) {
      if (followUp !== undefined) throw e;
      setError((e as Error).message);
    }
    await load();
  };

  return (
    <TooltipProvider>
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
        <BoardNotifications notices={notices} cardIds={cardsById} onRead={markRead} onOpenCard={id => {
          const card = cardsById.get(id);
          if (card) jumpTo(card);
        }} />
      </header>

      {data.source === "sample" && <div className="banner board-banner">Sample cards. Connect Notion to see your real board: set <code>NOTION_TOKEN</code> in <code>.env.local</code> and share To-Do&apos;s Kanban and Projects with the integration. Changes here only last until the server restarts.</div>}
      {data.warnings.map(w => <div key={w} className="banner board-banner">{w}</div>)}
      <BoardCycles velocity={data.velocity} carriedOver={open_.filter(c => cycles.get(c.id)?.carriedOver).length} />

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
        <button className="ghost" aria-pressed={insightsOpen} onClick={() => setViewParam(insightsOpen ? null : "insights")}>
          {insightsOpen ? "Board view" : "Insights"}
        </button>
        <button className="ghost" aria-expanded={historyOpen} onClick={() => setHistoryOpen(value => !value)}>Run history</button>
        <button className="ghost" aria-haspopup="dialog" onClick={() => setTemplatesOpen(true)}>Templates</button>
        <button className="ghost" onClick={() => setAddingProject(true)}>+ New project</button>
        <button className="primary add-btn" onClick={() => setEditor("new")} title="New card (n)">+ New card</button>
      </div>
      {(chipProjects.length > 0 || selectedProject) && (
        <div className="chips sub-chips" role="toolbar" aria-label="Projects">
          {chipProjects.map(p => (
            <div key={p.id} className="project-chip">
              <ProjectColorPicker project={p}
                onToggle={open => setColorProjectId(current => open ? p.id : current === p.id ? null : current)}
                onSave={async color => {
                  const updated = await writeBoard<Project>("/api/board/projects", { id: p.id, color }, "PATCH");
                  setData(board => board && { ...board, projects: board.projects.map(p => p.id === updated.id ? { ...p, color: updated.color } : p) });
                }} />
              <Chip small on={filter.kind === "project" && filter.value === p.id} label={p.name} n={count(c => c.projectId === p.id)}
                onClick={() => setFilter(filter.kind === "project" && filter.value === p.id ? (p.area ? { kind: "area", value: p.area } : { kind: "all" }) : { kind: "project", value: p.id })} />
            </div>
          ))}
          {selectedProject && <>
            <button className="ghost danger project-delete" aria-haspopup="dialog"
              onClick={() => setPendingDelete({ kind: "project", project: selectedProject })}><TrashIcon /> Delete project</button>
          </>}
        </div>
      )}

      {!insightsOpen && (
        <>
          <div className={searchStyles.controls} role="search" aria-label="Board cards">
            <input type="search" aria-label="Search board cards" placeholder="Search board cards…"
              value={query} onChange={e => setQuery(e.target.value)} />
            <select aria-label="Filter cards by column" value={column} onChange={e => setColumn(e.target.value as Column | "")}>
              <option value="">All columns</option>
              {data.columns.map(col => <option key={col.id} value={col.id}>{col.name}</option>)}
            </select>
            <select aria-label="Filter cards by label" value={labelId} disabled={!labels.length} onChange={e => setLabelId(e.target.value)}>
              <option value="">All labels</option>
              {labels.map(label => <option key={label.id} value={label.id}>{label.name}</option>)}
            </select>
            {filtering && <button className="ghost" onClick={clearSearch}>Clear filters</button>}
            <span className="spacer" />
            <button className="ghost" aria-haspopup="dialog" aria-keyshortcuts="Meta+k Control+k" onClick={() => setPaletteOpen(true)}>
              Commands <kbd>⌘ / Ctrl K</kbd>
            </button>
            <button className="ghost" aria-haspopup="dialog" aria-keyshortcuts="/" onClick={() => setJumpOpen(true)}>
              Jump to card <kbd>/</kbd>
            </button>
          </div>
          <SavedViewControls metadata={metadata} filters={filters} onApply={applyFilters} update={updateMetadata} busy={metadataBusy} />
          {metadataError && <p className="banner board-banner" role="alert">Labels and views: {metadataError}</p>}
          {filtering && <p className={searchStyles.summary} role="status">
            {filter.kind === "agent" && `${filter.value} · `}
            {visible.length ? `${visible.length} of ${data.cards.length} cards` : "No matching cards."}
          </p>}
        </>
      )}
      {jumpOpen && <BoardJump cards={data.cards} columns={data.columns} projects={projects}
        onClose={() => setJumpOpen(false)} onJump={jumpTo} />}
      {paletteOpen && <BoardCommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />}
      {selected.length > 0 && <BoardBulkBar count={selected.length} hidden={hiddenSelected} board={data} busy={bulkBusy}
        onApply={applyBulk} onDelete={() => setPendingDelete({ kind: "bulk" })}
        onClear={() => select({ type: "clear" })} />}
      {bulkFeedback && <p className={`banner board-banner ${bulkStyles.feedback}`} role={bulkFeedback.failed ? "alert" : "status"}>{bulkFeedback.message}</p>}

      {addingProject && <NewProjectForm areas={data.areas.map(a => a.name)} area={filterArea}
        onClose={() => setAddingProject(false)}
        onCreate={async input => {
          const project: Project = await writeBoard("/api/board/projects", input);
          setData(d => d && (d.projects.some(p => p.id === project.id) ? d : { ...d, projects: [...d.projects, project] }));
          if (editor) setDraftProjectId(project.id);
          else setFilter({ kind: "project", value: project.id });
          setAddingProject(false);
        }} />}

      {editor && <CardForm key={editor === "new" ? `new:${templateDraft?.key ?? 0}` : editor.id} card={editor === "new" ? undefined : editor}
        template={editor === "new" ? templateDraft?.template : undefined}
        projects={data.projects} areas={data.areas.map(a => a.name)} area={filterArea} projectId={filterProject} draftProjectId={draftProjectId}
        agentOptions={data.agentOptions} agentDefault={filter.kind === "agents"} onClose={closeEditor}
        onCreate={async c => {
          const { id } = await writeBoard<{ ok: true; id: string }>("/api/board", c);
          void load();
          return id;
        }}
        onEdit={async (id, edits) => { await saveCardEdits(id, edits); void load(); }} />}

      {splitTarget && <SplitCardDialog
        card={splitTarget}
        existingCount={(subCardsByParent.get(splitTarget.id) ?? []).length}
        project={splitTarget.projectId ? projects.get(splitTarget.projectId) : undefined}
        agentOptions={data.agentOptions}
        onClose={() => setSplitTarget(null)}
        onSplit={async input => {
          await writeBoard("/api/board/split", input);
          await load();
        }} />}

      {pendingDelete && <DeleteConfirmation
        name={pendingDelete.kind === "bulk" ? `${selected.length} selected ${selected.length === 1 ? "card" : "cards"}${hiddenSelected ? ` (${hiddenSelected} hidden by filters)` : ""}`
          : pendingDelete.kind === "card" ? pendingDelete.card.title : pendingDelete.project.name}
        linkedCount={pendingDelete.kind === "project" ? data.cards.filter(c => c.projectId === pendingDelete.project.id).length : 0}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          setPendingDelete(null);
          if (pendingDelete.kind === "bulk") applyBulk({ kind: "delete" });
          else if (pendingDelete.kind === "card") remove(pendingDelete.card.id);
          else removeProject(pendingDelete.project);
        }} />}

      {historyOpen && <BoardRunHistory fetchedAt={data.fetchedAt} onClose={() => setHistoryOpen(false)} />}
      {templatesOpen && <BoardTemplatesDialog areas={data.areas} projects={data.projects} agentOptions={data.agentOptions}
        onClose={() => setTemplatesOpen(false)}
        onUseTemplate={template => {
          setTemplatesOpen(false);
          setDraftProjectId(null);
          setTemplateDraft(current => ({ template, key: (current?.key ?? 0) + 1 }));
          setEditor("new");
        }}
        onCardCreated={() => void load()} />}
      {insightsOpen ? (
        <BoardInsights cards={data.cards} projects={projects} scope={filter} fetchedAt={data.fetchedAt} onClose={() => setViewParam(null)} />
      ) : (
      <div className="board">
        {data.columns.map(col => {
          const cards = visible.filter(c => c.column === col.id).sort(col.id === "week" ? compareWeekCards : byRecent);
          const colPoints = sumPoints(cards);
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
              <h3>{col.id === "week" ? `${col.name} · ${data.weekLabel}` : col.name} <span>{cards.length}{colPoints > 0 ? ` · ${colPoints} pts` : ""}</span></h3>
              <div className="col-cards">
                {cards.map(c => (
                  <CardView key={c.id} card={c} aifredJrRunEnabled={data.aifredJrRunEnabled} color={colorOf(c)} project={c.projectId ? projects.get(c.projectId) : undefined}
                    cycle={cycles.get(c.id)!}
                    parent={c.parentId ? cardsById.get(c.parentId) : undefined}
                    subCards={subCardsByParent.get(c.id) ?? []}
                    selected={selection.has(c.id)} selectionBusy={bulkBusy}
                    onSelect={() => {
                      setBulkFeedback(null);
                      select({ type: "toggle", id: c.id });
                    }}
                    labels={labels} assignedLabels={cardLabels(metadata ?? emptyMetadata, c.id)}
                    labelsBusy={metadataBusy} onLabel={metadata ? change => updateMetadata({ action: "label", cardId: c.id, ...change }) : undefined}
                    open={open === c.id} highlight={open === c.id && jumpTarget?.id === c.id}
                    onToggle={() => { setJumpTarget(null); setOpen(o => (o === c.id ? null : c.id)); }}
                    onDragStart={() => setDragId(c.id)} onDragEnd={() => { setDragId(null); setOverCol(null); }}
                    onMove={col => move(c, col)} onAppStatus={s => setAppStatus(c, s)} onRun={followUp => run(c, followUp)} onEdit={() => setEditor(c)}
                    onSplit={() => setSplitTarget(c)} onJump={jumpTo} cardsById={cardsById} onLinksChanged={load}
                    agentOptions={data.agentOptions} onAgent={async agent => { await saveCardEdits(c.id, { agent }); await load(); }}
                    onEstimate={async estimate => { await saveCardEdits(c.id, { estimate }); await load(); }}
                    onResult={() => setResultCard(c)}
                    onCancel={async () => {
                      try { await writeBoard("/api/board/cancel", { id: c.id }); }
                      finally { await load(); }
                    }}
                    onDelete={() => setPendingDelete({ kind: "card", card: c })} columns={data.columns} fetchedAt={data.fetchedAt} onComment={load}
                    pasteEnabled={!editor && !splitTarget && !addingProject && !colorPickerOpen && !jumpOpen && !paletteOpen && !pendingDelete && !resultCard && !templatesOpen} />
                ))}
                {cards.length === 0 && <div className="col-empty">{dragId ? "Drop here" : "Nothing here"}</div>}
              </div>
            </section>
          );
        })}
      </div>
      )}
      {resultCard && <AgentResultDialog card={resultCard} sample={data.source === "sample"} onClose={() => setResultCard(null)} />}
      <div className="foot">Tasks live in Notion and applications in your Job Search Tracker. Changes here write back to them. Drag a card, or open it to move or edit it · n = new card</div>
    </div>
    </TooltipProvider>
  );
}

function Chip({ on, onClick, label, n, color, small }: { on: boolean; onClick: () => void; label: string; n?: number; color?: string; small?: boolean }) {
  return (
    <button className={`chip ${on ? "on" : ""} ${small ? "small" : ""}`} onClick={onClick} aria-pressed={on}>
      {color && <span className="chip-dot" style={{ background: color }} />}{label}{n !== undefined && <span className="chip-n">{n}</span>}
    </button>
  );
}

function TrashIcon() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M5 6l1 14a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1l1-14M10 10v7m4-7v7" />
    </svg>
  );
}

function AgentSelect({ agent, agentOptions, disabled, onChange, className }: {
  agent: NonNullable<Card["agent"]> | ""; agentOptions: Board["agentOptions"]; disabled?: boolean;
  onChange: (agent: NonNullable<Card["agent"]> | "") => void; className?: string;
}) {
  return (
    <label className={className}>Agent{" "}
      <select value={agent} disabled={disabled} onChange={e => onChange(agentOptions.find(x => x.value === e.target.value)?.value ?? "")}>
        <option value="">None (it&apos;s mine)</option>
        {agent && !agentOptions.some(x => x.value === agent) && <option>{agent}</option>}
        {agentOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
  );
}

function AgentBadge({ agent, running }: { agent: Card["agent"]; running?: boolean }) {
  if (!agent) return null;
  return <span className="ktag agent" data-agent={normalizeAgent(agent)}>{running ? "⟳ " : "⚙ "}{agent}</span>;
}

function EstimateSelect({ value, disabled, onChange, className }: {
  value: string; disabled?: boolean; onChange: (value: string) => void; className?: string;
}) {
  const numeric = value ? Number(value) : null;
  const hasCustom = numeric !== null && !ESTIMATES.some(preset => preset === numeric);
  return (
    <label className={className}>Estimate{" "}
      <select value={value} disabled={disabled} onChange={e => onChange(e.target.value)}>
        <option value="">None</option>
        {hasCustom && <option value={value}>{formatEstimate(numeric)}</option>}
        {ESTIMATES.map(preset => <option key={preset} value={String(preset)}>{formatEstimate(preset)}</option>)}
      </select>
    </label>
  );
}

function CardView({ card: c, aifredJrRunEnabled, cycle, color, project, parent, subCards, labels, assignedLabels, labelsBusy, onLabel, open, highlight, selected, selectionBusy, onSelect, onToggle, onDragStart, onDragEnd, onMove, onAppStatus, onRun, onEdit, onSplit, onJump, cardsById, onLinksChanged, onAgent, onEstimate, onDelete, onResult, onCancel, onComment, columns, fetchedAt, pasteEnabled, agentOptions }: {
  cycle: CardCycle;
  aifredJrRunEnabled?: boolean;
  selected: boolean; selectionBusy: boolean; onSelect: () => void;
  card: Card; color: string; project?: Project; parent?: Card; subCards: Card[]; open: boolean; highlight: boolean; onToggle: () => void; onDragStart: () => void; onDragEnd: () => void;
  labels: BoardLabel[]; assignedLabels: BoardLabel[]; labelsBusy: boolean; onLabel?: (change: LabelChange) => Promise<unknown>;
  onMove: (c: Column) => void; onAppStatus: (s: string) => void; onRun: (followUp?: string) => Promise<void>; onEdit: () => void; onSplit: () => void; onJump: (card: Card) => void; onDelete: () => void; onResult: () => void; columns: Board["columns"]; fetchedAt: number; pasteEnabled: boolean;
  agentOptions: Board["agentOptions"]; onAgent: (agent: Card["agent"] | null) => Promise<void>;
  onEstimate: (estimate: number | null) => Promise<void>;
  cardsById: Map<string, Card>; onLinksChanged: () => Promise<void>;
  onCancel: () => Promise<void>;
  onComment: () => void;
}) {
  const [pendingAgent, setPendingAgent] = useState<NonNullable<Card["agent"]> | "" | null>(null);
  const [pendingEstimate, setPendingEstimate] = useState<string | null>(null);
  const [agentError, setAgentError] = useState("");
  const [followUp, setFollowUp] = useState("");
  const [submittingFollowUp, setSubmittingFollowUp] = useState(false);
  const [followUpError, setFollowUpError] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState("");
  const running = c.status === "Running" || c.canCancelRun;
  const draggable = c.source !== "app" && !running && !submittingFollowUp;
  const busy = running || cancelling || pendingAgent !== null || pendingEstimate !== null || submittingFollowUp;
  const aifredJrUnavailable = c.agent === AIFRED_JR && !aifredJrRunEnabled;
  const canRun = c.source === "agent" && !aifredJrUnavailable;
  const canFollowUp = canRun && c.column === "waiting" && !running;
  const notionLink = c.url && c.url !== "#" &&
    <a className="ghost-link" href={c.url} target="_blank" rel="noreferrer">Open in Notion ↗</a>;
  const due = dueTag(c);
  const when = scheduleLabel(c.start, c.end);
  const hasSavedResult = c.source === "agent" && !isLinusWebhookAgent(c.agent);
  const doneSubs = subCards.filter(sub => sub.column === "done").length;
  const blockerCount = activeBlockers(c, cardsById).length;
  const blocksCount = c.links?.blocks?.length ?? 0;
  const changeAgent = async (agent: NonNullable<Card["agent"]> | "") => {
    setPendingAgent(agent);
    setAgentError("");
    try { await onAgent(agent || null); }
    catch (e) { setAgentError((e as Error).message); }
    finally { setPendingAgent(null); }
  };
  const changeEstimate = async (value: string) => {
    setPendingEstimate(value);
    setAgentError("");
    try { await onEstimate(value ? Number(value) : null); }
    catch (e) { setAgentError((e as Error).message); }
    finally { setPendingEstimate(null); }
  };
  const cancel = async () => {
    setCancelling(true);
    setCancelError("");
    try { await onCancel(); }
    catch (e) { setCancelError((e as Error).message); }
    finally { setCancelling(false); }
  };
  return (
    <article id={`board-card-${c.id}`} className={`kcard ${open ? "open" : ""} ${running ? "running" : ""} ${highlight ? searchStyles.target : ""} ${selected ? bulkStyles.selected : ""}`} draggable={draggable}
      onDragStart={e => { e.dataTransfer.setData("text/plain", c.id); e.dataTransfer.effectAllowed = "move"; onDragStart(); }} onDragEnd={onDragEnd}>
      <div className="kbar" style={{ background: color }} />
      <div className={bulkStyles.selection}>
      {(selected || canBulkEdit(c)) && <input type="checkbox" aria-label={`Select ${c.title}`} checked={selected}
        disabled={selectionBusy} onChange={onSelect} />}
      <button className="kmain" onClick={onToggle} aria-expanded={open}>
        {parent && <div className="kparent" title={`Sub card of ${parent.title}`}>↳ {parent.title}</div>}
        <div className="kt">{c.title}</div>
        {c.subtitle && <div className="ks">{c.subtitle}</div>}
        <div className="ktags">
          {project && <span className="ktag" style={{ color: project.color, borderColor: `color-mix(in srgb, ${project.color} 45%, transparent)` }}>{project.name}</span>}
          {!project && c.area && c.source !== "app" && <span className="ktag">{c.area}</span>}
          <AgentBadge agent={c.agent} running={running} />
          {blockerCount > 0 && <span className={`ktag ${linkStyles.blocked}`}>Blocked ({blockerCount})</span>}
          {blocksCount > 0 && <span className="ktag">Blocks {blocksCount}</span>}
          {!!c.links?.duplicates?.length && <span className="ktag">Duplicate</span>}
          {subCards.length > 0 && (
            <span className={`ktag subcount ${doneSubs === subCards.length ? "done" : ""}`}>
              ↳ {doneSubs > 0 ? `${doneSubs}/${subCards.length} done` : `${subCards.length} sub ${subCards.length === 1 ? "card" : "cards"}`}
            </span>
          )}
          {c.source === "app" && <span className="ktag app">{c.status}</span>}
          {c.priority && <span className={`ktag prio-${c.priority.toLowerCase()}`} title="Priority">{c.priority}</span>}
          {c.estimate != null && <span className="ktag estimate" title={`Estimate: ${formatEstimate(c.estimate)}`}>{formatEstimate(c.estimate)}</span>}
          {due && <span className={`ktag due ${due.state}`} title={`Due ${c.due}`}>{due.label}</span>}
          {when && <span className="ktag when" title={`Start ${c.start?.replace("T", " ")}${c.end ? ` · End ${c.end.replace("T", " ")}` : ""}`}>{when}</span>}
          <CardCycleTag cycle={cycle} />
          {assignedLabels.map(label => <CardLabelBadge key={label.id} label={label} />)}
        </div>
        {c.meta && <div className="km">{c.meta}</div>}
      </button>
      </div>
      {subCards.length > 0 && (
        <ul className="ksubcards" aria-label={`Sub cards of ${c.title}`}>
          {subCards.map(sub => {
            const subRunning = sub.status === "Running" || sub.canCancelRun;
            const subDone = sub.column === "done";
            return (
              <li key={sub.id}>
                <button className={`ksubcard ${subDone ? "done" : ""} ${subRunning ? "running" : ""}`} onClick={() => onJump(sub)}>
                  <span className="ksubcard-dot" aria-hidden="true" />
                  <span className="ksubcard-title">{sub.title}</span>
                  <AgentBadge agent={sub.agent} running={subRunning} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {c.pullRequest &&
        <a className="kpr-link" href={c.pullRequest.url} target="_blank" rel="noreferrer">
          <span>PR #{c.pullRequest.number}{c.pullRequest.state ? ` · ${pullStateLabels[c.pullRequest.state]}` : ""}</span>
          <span aria-hidden="true">↗</span>
        </a>}
      {hasSavedResult && !running && (c.result || c.status === "Needs review") &&
        <button className="kresult-trigger" aria-haspopup="dialog" onClick={onResult}>View result <span aria-hidden="true">↗</span></button>}
      {canFollowUp && (
        <form className="kfollowup" onSubmit={async e => {
          e.preventDefault();
          const notes = followUp.trim();
          if (busy || !notes) return;
          setSubmittingFollowUp(true);
          setFollowUpError("");
          try { await onRun(notes); setFollowUp(""); }
          catch (err) { setFollowUpError((err as Error).message); }
          finally { setSubmittingFollowUp(false); }
        }}>
          <label>
            Follow-up reply
            <textarea rows={2} placeholder="What should the agent do next?" maxLength={COMMENT_LIMIT}
              value={followUp} onChange={e => setFollowUp(e.target.value)} disabled={busy} />
          </label>
          <div className="kactions">
            <button className="primary" type="submit" disabled={busy || !followUp.trim()}>
              {submittingFollowUp ? "Starting…" : "Re-run with follow-up"}
            </button>
            <button className="ghost" type="button" disabled={busy} onClick={() => onMove("done")}>Mark done</button>
            {notionLink}
          </div>
          {followUpError && <p className="sub" role="alert">{followUpError}</p>}
        </form>
      )}
      {(c.canCancelRun || cancelling) && (
        <div className="kcancel">
          <button className="ghost danger" onClick={cancel} disabled={cancelling} aria-label={cancelling ? undefined : `Cancel run for ${c.title}`}>
            {cancelling ? "Cancelling…" : "Cancel"}
          </button>
        </div>
      )}
      {cancelError && <p className="kcancel sub" role="alert">{cancelError}</p>}
      {open && (
        <div className="kdetail">
          {parent && (
            <button className="ghost kparent-jump" onClick={() => onJump(parent)}>
              Parent: {parent.title} ↗
            </button>
          )}
          {c.request && <p className="kreq"><b>Request</b><br />{c.request}</p>}
          {c.notes && <p className="kreq">{c.notes}</p>}
          {!hasSavedResult && c.result && <p className="kreq"><b>Result</b><br />{c.result.length > 400 ? `${c.result.slice(0, 400)}…` : c.result}</p>}
          <div className="kactions">
            {canRun && <button className="primary" disabled={busy} onClick={() => onRun()}>{running ? "Running…" : c.result ? "Run again" : "Run"}</button>}
            {aifredJrUnavailable && <span className="sub">Set up the Aifred Jr webhook on the server to enable Run.</span>}
            {c.source !== "app" && !c.parentId && (
              <button className="ghost" disabled={busy} aria-haspopup="dialog" onClick={onSplit}>
                {subCards.length ? "Add sub cards" : "Split"}
              </button>
            )}
            {c.source !== "app" && (
              <div className="kicon-pair">
                <button className="ghost kicon" disabled={busy} onClick={onEdit} aria-haspopup="dialog" aria-label="Edit card" title="Edit card">
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m14 6 4 4M4 20l1-5L16 4a2.83 2.83 0 0 1 4 4L9 19Z" />
                  </svg>
                </button>
                <button className="ghost danger kicon" disabled={busy} onClick={onDelete} aria-label="Delete" title="Delete">
                  <TrashIcon />
                </button>
              </div>
            )}
            {c.source === "app" ? (
              <label className="kselect">Status{" "}
                <select value={APP_STATUSES.includes(c.status) ? c.status : ""} onChange={e => onAppStatus(e.target.value)}>
                  {!APP_STATUSES.includes(c.status) && <option value="">{c.status}</option>}
                  {APP_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
            ) : (
              <label className="kselect">Move to{" "}
                <select value={c.column} disabled={running} onChange={e => onMove(e.target.value as Column)}>
                  {columns.map(col => <option key={col.id} value={col.id}>{col.name}</option>)}
                </select>
              </label>
            )}
            {c.source !== "app" && <AgentSelect className="kselect" agent={pendingAgent ?? c.agent ?? ""} agentOptions={agentOptions} disabled={busy} onChange={changeAgent} />}
            {c.source !== "app" && <EstimateSelect className="kselect" value={pendingEstimate ?? (c.estimate != null ? String(c.estimate) : "")} disabled={busy} onChange={changeEstimate} />}
            {c.contextUrl
              ? <a className="ghost-link context-link" href={c.contextUrl} target="_blank" rel="noreferrer">Open {c.agent ?? "agent"} context ↗</a>
              : hasSavedResult && !running && c.result && <button className="ghost context-link" aria-haspopup="dialog" onClick={onResult}>Open {c.agent} context ↗</button>}
            {!canFollowUp && notionLink}
          </div>
          {agentError && <p className="sub" role="alert" style={{ color: "var(--critical)" }}>{agentError}</p>}
          {onLabel && <CardLabelEditor labels={labels} assigned={assignedLabels} busy={labelsBusy} onChange={onLabel} />}
          {c.source !== "app" && <CardLinks card={c} cardsById={cardsById} onJump={onJump} onChanged={onLinksChanged} />}
          {c.source !== "app" && <CardImages id={c.id} pasteEnabled={pasteEnabled} />}
          <CardActivity id={c.id} fetchedAt={fetchedAt} onComment={onComment} />
        </div>
      )}
    </article>
  );
}

function NewProjectForm({ areas, area, onClose, onCreate }: {
  areas: string[]; area: string | null; onClose: () => void; onCreate: (project: NewProject) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [selectedArea, setSelectedArea] = useState(area && areas.includes(area) ? area : "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await onCreate({ name, area: selectedArea || null }); }
    catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <form className="card newcard" aria-label="New project" onSubmit={submit}>
      <input autoFocus className="nc-title" aria-label="Project name" placeholder="Project name" value={name} onChange={e => setName(e.target.value)} />
      <div className="nc-row">
        <label>Area <select value={selectedArea} onChange={e => setSelectedArea(e.target.value)}><option value="">None</option>{areas.map(a => <option key={a}>{a}</option>)}</select></label>
      </div>
      {err && <div className="sub" role="alert" style={{ color: "var(--critical)" }}>{err}</div>}
      <div className="nc-actions">
        <button className="primary" disabled={busy || !name.trim()}>{busy ? "Adding…" : "Add project"}</button>
        <button type="button" className="ghost" disabled={busy} onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}

function ProjectColorPicker({ project, onToggle, onSave }: { project: Project; onToggle: (open: boolean) => void; onSave: (color: string) => Promise<void> }) {
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const label = `Edit color for ${project.name}`;
  const save = async (color: string) => {
    if (busy) return;
    if (NOTION_HEX[color] === project.color) {
      popover.current?.hidePopover();
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await onSave(color);
      popover.current?.hidePopover();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" className="project-color-trigger" popoverTarget={id} aria-label={label} title={label}>
        <span aria-hidden="true" style={{ backgroundColor: project.color }} />
      </button>
      <div id={id} ref={popover} popover="auto" className="project-color-popover" role="group" aria-label={label}
        onToggle={e => {
          const open = e.newState === "open";
          onToggle(open);
          if (open) e.currentTarget.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus();
        }}>
        <div className="project-color-swatches">
          {projectSwatches.map(color => {
            const name = color[0].toUpperCase() + color.slice(1);
            return <button key={color} type="button" style={{ backgroundColor: NOTION_HEX[color] }}
              aria-label={name} title={name} aria-pressed={project.color === NOTION_HEX[color]} aria-disabled={busy}
              onClick={() => void save(color)} />;
          })}
        </div>
        {err && <p className="project-color-error" role="alert">{err}</p>}
      </div>
    </>
  );
}

function DeleteConfirmation({ name, linkedCount, onCancel, onConfirm }: { name: string; linkedCount: number; onCancel: () => void; onConfirm: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog ref={dialog} className="delete-dialog" role="alertdialog" aria-labelledby="delete-title"
      aria-describedby={linkedCount > 0 ? "delete-name delete-note" : "delete-name"}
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
      <p id="delete-name">{name}</p>
      {linkedCount > 0 && <p id="delete-note">{linkedCount} {linkedCount === 1 ? "card" : "cards"} in this project will stay on the board without a project.</p>}
      <div className="delete-actions">
        <button className="ghost" onClick={() => { dialog.current?.close(); onCancel(); }}>No</button>
        <button className="ghost danger" onClick={() => { dialog.current?.close(); onConfirm(); }}>Yes</button>
      </div>
    </dialog>
  );
}

function CardForm({ card, template, projects, areas, area, projectId, draftProjectId, agentOptions, agentDefault, onClose, onCreate, onEdit }: {
  card?: Card; projects: Project[]; areas: string[]; area: string | null; projectId: string | null; draftProjectId: string | null; agentDefault: boolean;
  template?: CardTemplate;
  agentOptions: Board["agentOptions"]; onClose: () => void; onCreate: (c: NewCard) => Promise<string>; onEdit: (id: string, edits: CardEdits) => Promise<void>;
}) {
  const originalTitle = card?.fullTitle ?? card?.title ?? template?.title ?? "";
  const [title, setTitle] = useState(originalTitle);
  const [a, setA] = useState((card ? card.area : template?.area ??
    (template?.projectId ? projects.find(item => item.id === template.projectId)?.area : area)) ?? "");
  const [pickedProjectId, setP] = useState((card ? card.projectId : template?.projectId ?? (template?.area ? null : projectId)) ?? "");
  const [missingProjectId] = useState(() => card?.projectId && !projects.some(x => x.id === card.projectId) ? card.projectId : null);
  const p = pickedProjectId === missingProjectId || projects.some(x => x.id === pickedProjectId) ? pickedProjectId : "";
  const [agent, setAgent] = useState<NonNullable<Card["agent"]> | "">(card ? card.agent ?? "" : template?.agent ?? (agentDefault ? "Claude Code" : ""));
  const [request, setRequest] = useState(card?.request ?? template?.request ?? "");
  const [priority, setPriority] = useState<Priority | "">(card?.priority ?? template?.priority ?? "");
  const [estimate, setEstimate] = useState(card?.estimate != null ? String(card.estimate) : "");
  const [due, setDue] = useState(card?.due ?? "");
  const [startDate, setStartDate] = useState(card?.start?.slice(0, 10) ?? "");
  const [startTime, setStartTime] = useState(card?.start?.slice(11, 16) ?? "");
  const [endDate, setEndDate] = useState(card?.end?.slice(0, 10) ?? "");
  const [endTime, setEndTime] = useState(card?.end?.slice(11, 16) ?? "");
  const [column, setColumn] = useState<Column>(template?.column ?? "backlog");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [imageError, setImageError] = useState("");
  const [createdId, setCreatedId] = useState<string>();
  const [draftImages, setDraftImages] = useState<{ file: File; url: string }[]>([]);
  const previewUrls = useRef(new Set<string>());
  const dialog = useRef<HTMLDialogElement>(null);
  const pickable = projects.filter(x => x.id === p || (x.active && (x.id === draftProjectId || !a || x.area === a)));

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    const urls = previewUrls.current;
    return () => { urls.forEach(url => URL.revokeObjectURL(url)); urls.clear(); };
  }, []);

  const addImages = (files: File[]) => {
    if (!files.length) return;
    const errors: string[] = [];
    const drafts = files.flatMap(file => {
      const error = imageFileError(file.size, file.type);
      if (error) { errors.push(`${file.name}: ${error}`); return []; }
      const url = URL.createObjectURL(file);
      previewUrls.current.add(url);
      return [{ file, url }];
    });
    setDraftImages(current => [...current, ...drafts]);
    setImageError(errors.join("; "));
  };
  const removeImage = (url: string) => {
    URL.revokeObjectURL(url);
    previewUrls.current.delete(url);
    setDraftImages(current => current.filter(image => image.url !== url));
  };

  const close = () => {
    dialog.current?.close();
    onClose();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setErr(null);
    const at = (d: string, t: string) => (d ? (t ? `${d}T${t}` : d) : null);
    const start = at(startDate, startTime);
    const end = at(endDate || (endTime ? startDate : ""), endTime);
    try {
      if (startTime && !startDate) throw new Error("Give the start a date");
      if ((endDate || endTime) && !startDate) throw new Error("Give a start before an end");
      if (card) {
        const edits: CardEdits = {};
        if (title.trim() !== originalTitle.trim()) edits.title = title;
        if (a !== (card.area ?? "") || (!p && card.projectId)) edits.area = a || null;
        if (p !== (card.projectId ?? "")) edits.projectId = p || null;
        if (agent !== (card.agent ?? "")) edits.agent = agent || null;
        if (request.trim() !== (card.request ?? "").trim()) edits.request = request;
        if (priority !== (card.priority ?? "")) edits.priority = priority || null;
        const parsedEstimate = estimate ? Number(estimate) : null;
        if (parsedEstimate !== (card.estimate ?? null)) edits.estimate = parsedEstimate;
        if (due !== (card.due ?? "")) edits.due = due || null;
        if (start !== (card.start ?? null) || end !== (card.end ?? null)) Object.assign(edits, { start, end });
        if (Object.keys(edits).length) await onEdit(card.id, edits);
        close();
      } else {
        const parsedEstimate = estimate ? Number(estimate) : null;
        const id = createdId ?? await onCreate({ title, area: a || null, projectId: p || null, agent: agent || null, request: agent || template ? request : "", column, priority: priority || null, estimate: parsedEstimate, due: due || null, start, end });
        setCreatedId(id);
        const errors: string[] = [];
        for (const { file, url } of draftImages) {
          try {
            await uploadCardImage(id, file);
            removeImage(url);
          } catch (err) {
            errors.push(`${file.name}: ${(err as Error).message}`);
          }
        }
        if (errors.length) throw new Error(`Card created, but some images could not be attached. ${errors.join("; ")}`);
        close();
      }
    }
    catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  const form = (
    <form className="card newcard" onSubmit={submit} aria-label={card ? "Edit card" : "New card"} onPaste={event => {
      if (card || busy) return;
      const files = pastedImages(event);
      if (!files.length) return;
      event.preventDefault();
      addImages(files);
    }}>
      {card && <strong id="card-edit-title">Edit card</strong>}
      <fieldset className="nc-fields" disabled={!!createdId}>
      {card?.fullTitle
        ? <textarea className="nc-title" aria-label="Title" value={title} onChange={e => setTitle(e.target.value)} rows={2} />
        : <input autoFocus={!card} className="nc-title" aria-label="Title" placeholder={agent ? "What should the agent do? (short title)" : card ? "Card title" : "New card"} value={title} onChange={e => setTitle(e.target.value)} />}
      <div className="nc-row">
        <label>Area <select value={a} onChange={e => { setA(e.target.value); setP(""); }}><option value="">None</option>{a && !areas.includes(a) && <option>{a}</option>}{areas.map(x => <option key={x}>{x}</option>)}</select></label>
        <label>Project <select value={p} onChange={e => { setP(e.target.value); const pr = projects.find(x => x.id === e.target.value); if (pr?.area) setA(pr.area); }}><option value="">None</option>{p && !projects.some(x => x.id === p) && <option value={p}>Current project</option>}{pickable.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <AgentSelect agent={agent} agentOptions={agentOptions} onChange={setAgent} />
        <label>Priority <select value={priority} onChange={e => setPriority(PRIORITIES.find(x => x === e.target.value) ?? "")}><option value="">None</option>{PRIORITIES.map(x => <option key={x}>{x}</option>)}</select></label>
        <EstimateSelect value={estimate} onChange={setEstimate} />
        <label>Due <input type="date" value={due} onChange={e => setDue(e.target.value)} /></label>
        <label>Starts <input type="date" aria-label="Start date" value={startDate} onChange={e => setStartDate(e.target.value)} />
          <input type="time" aria-label="Start time" value={startTime} onChange={e => setStartTime(e.target.value)} /></label>
        <label>Ends <input type="date" aria-label="End date" value={endDate} onChange={e => setEndDate(e.target.value)} />
          <input type="time" aria-label="End time" value={endTime} onChange={e => setEndTime(e.target.value)} /></label>
        {!card && <label>Column <select value={column} onChange={e => setColumn(e.target.value as Column)}>
          {(template ? COLUMNS : COLUMNS.slice(0, 3)).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>}
      </div>
      {(agent || card?.request || template?.request) && <textarea aria-label="Request" placeholder="Details for the agent: what to find or make, and where to save it. It starts only when you press Run." value={request} onChange={e => setRequest(e.target.value)} rows={3} />}
      </fieldset>
      {!card && <section className="kimages" aria-label="Images">
        <h4>Images</h4>
        {!!draftImages.length && <ul className="kimage-grid">
          {draftImages.map(({ file, url }) => <li key={url}>
            <div className="kimage-thumb" title={file.name}><ImagePreview src={url} name={file.name} /></div>
            <button type="button" className="ghost danger kimage-remove" disabled={busy} onClick={() => removeImage(url)} aria-label={`Remove ${file.name}`} title="Remove image">×</button>
          </li>)}
        </ul>}
        <ImagePicker disabled={busy} onFiles={addImages} />
        {imageError && <p className="kimage-error" role="alert">{imageError}</p>}
      </section>}
      {err && <div className="sub" role="alert" style={{ color: "var(--critical)" }}>{err}</div>}
      <div className="nc-actions">
        <button className="primary" disabled={busy || !title.trim() || (!!createdId && !draftImages.length)}>
          {card ? (busy ? "Saving…" : "Save changes") : createdId ? (busy ? "Attaching…" : "Attach remaining images") : (busy ? "Adding…" : "Add card")}
        </button>
        <button type="button" className="ghost" disabled={busy} onClick={close}>{createdId ? "Done" : "Cancel"}</button>
      </div>
    </form>
  );
  return card ? (
    <dialog ref={dialog} className="card-edit-dialog" aria-labelledby="card-edit-title"
      onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
      {form}
    </dialog>
  ) : form;
}
