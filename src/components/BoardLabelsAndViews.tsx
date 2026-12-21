import { useEffect, useRef, useState } from "react";
import { BOARD_NAME_LIMIT, sameBoardFilters, type BoardFilters, type BoardLabel, type BoardMetadata, type BoardMetadataChange, type LabelChange } from "@/lib/board-views";
import styles from "./BoardLabelsAndViews.module.css";

const endpoint = "/api/board/metadata";

async function fetchMetadata(options?: RequestInit): Promise<BoardMetadata> {
  const response = await fetch(endpoint, { cache: "no-store", ...options });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || response.statusText);
  return body;
}

export function useBoardMetadata() {
  const [metadata, setMetadata] = useState<BoardMetadata | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const revision = useRef(0);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (writing.current) return;
      const current = ++revision.current;
      try {
        const next = await fetchMetadata();
        if (alive && current === revision.current) { setMetadata(next); setError(""); }
      } catch (error) {
        if (alive && current === revision.current) setError((error as Error).message);
      }
    };
    void load();
    window.addEventListener("focus", load);
    const timer = window.setInterval(load, 60_000);
    return () => {
      alive = false;
      window.removeEventListener("focus", load);
      window.clearInterval(timer);
    };
  }, []);

  async function update(change: BoardMetadataChange) {
    if (writing.current) throw new Error("Another update is in progress");
    writing.current = true;
    ++revision.current;
    setBusy(true);
    try {
      const next = await fetchMetadata({
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(change),
      });
      setMetadata(next);
      setError("");
      return next;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  return { metadata, busy, error, update };
}

export function SavedViewControls({ metadata, filters, onApply, update, busy }: {
  metadata: BoardMetadata | null; filters: BoardFilters; onApply: (filters: BoardFilters) => void;
  update: (change: BoardMetadataChange) => Promise<BoardMetadata>; busy: boolean;
}) {
  const [selected, setSelected] = useState("");
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const active = metadata?.views.find(view => view.id === selected && sameBoardFilters(view.filters, filters));

  return (
    <div className={styles.saved} role="group" aria-label="Saved views">
      <span className={styles.heading}>Views</span>
      <select aria-label="Saved views" value={active?.id ?? ""} disabled={!metadata?.views.length || busy}
        onChange={event => {
          const view = metadata?.views.find(view => view.id === event.target.value);
          if (view) { setSelected(view.id); setError(""); onApply(view.filters); }
        }}>
        <option value="" disabled>{metadata?.views.length ? "Choose a view" : "No saved views"}</option>
        {metadata?.views.map(view => <option key={view.id} value={view.id}>{view.name}</option>)}
      </select>
      {naming ? (
        <form className={styles.row} onSubmit={async event => {
          event.preventDefault();
          setError("");
          try {
            const next = await update({ action: "save-view", name, filters });
            setSelected(next.views.find(view => view.name === name.trim())?.id ?? "");
            setName(""); setNaming(false);
          } catch (error) { setError((error as Error).message); }
        }}>
          <input aria-label="View name" placeholder="View name" required maxLength={BOARD_NAME_LIMIT} value={name}
            onChange={event => setName(event.target.value)} />
          <button className="ghost" disabled={busy || !name.trim()}>Save</button>
          <button type="button" className="ghost" onClick={() => { setNaming(false); setName(""); setError(""); }}>Cancel</button>
        </form>
      ) : (
        <button className="ghost" disabled={!metadata || busy} onClick={() => { setNaming(true); setError(""); }}>Save current view</button>
      )}
      {active && !naming && <button className="ghost danger" disabled={busy} onClick={async () => {
        setError("");
        try { await update({ action: "delete-view", id: active.id }); setSelected(""); }
        catch (error) { setError((error as Error).message); }
      }}>Delete view</button>}
      {error && <span className={styles.error} role="alert">{error}</span>}
    </div>
  );
}

export function CardLabelBadge({ label }: { label: BoardLabel }) {
  return <span className={`ktag ${styles.badge}`} title={`Label: ${label.name}`}>{label.name}</span>;
}

export function CardLabelEditor({ labels, assigned, onChange, busy }: {
  labels: BoardLabel[]; assigned: BoardLabel[]; onChange: (change: LabelChange) => Promise<unknown>; busy: boolean;
}) {
  const [name, setName] = useState("");
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const available = labels.filter(label => !assigned.some(current => current.id === label.id));

  async function change(input: LabelChange) {
    setError("");
    try { await onChange(input); return true; }
    catch (error) { setError((error as Error).message); return false; }
  }

  return (
    <div className={styles.editor} role="group" aria-label="Card labels">
      <span className={styles.heading}>Labels</span>
      {assigned.length > 0 && <div className={styles.row}>{assigned.map(label => (
        <button key={label.id} type="button" className={`ktag ${styles.badge} ${styles.remove}`} disabled={busy}
          aria-label={`Remove label ${label.name}`} onClick={() => change({ labelId: label.id, assigned: false })}>
          {label.name} <span aria-hidden="true">×</span>
        </button>
      ))}</div>}
      {available.length > 0 && (
        <form className={styles.row} onSubmit={async event => {
          event.preventDefault();
          if (selected && await change({ labelId: selected, assigned: true })) setSelected("");
        }}>
          <select aria-label="Existing label" value={selected} onChange={event => setSelected(event.target.value)}>
            <option value="">Choose a label</option>
            {available.map(label => <option key={label.id} value={label.id}>{label.name}</option>)}
          </select>
          <button className="ghost" disabled={busy || !selected}>Add</button>
        </form>
      )}
      <form className={styles.row} onSubmit={async event => {
        event.preventDefault();
        if (name.trim() && await change({ name })) setName("");
      }}>
        <input aria-label="New label name" placeholder="New label…" required maxLength={BOARD_NAME_LIMIT} value={name}
          onChange={event => setName(event.target.value)} />
        <button className="ghost" disabled={busy || !name.trim()}>Create</button>
      </form>
      {error && <span className={styles.error} role="alert">{error}</span>}
    </div>
  );
}
