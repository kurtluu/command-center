"use client";
import { useEffect, useRef, useState } from "react";
import type { Board, Card, Column, Project, SubCardDraft } from "@/lib/board-shared";

type DraftRow = {
  key: number;
  title: string;
  agent: NonNullable<Card["agent"]> | "";
  request: string;
};

export default function SplitCardDialog({
  card,
  existingCount,
  project,
  agentOptions,
  onClose,
  onSplit,
}: {
  card: Card;
  existingCount: number;
  project?: Project;
  agentOptions: Board["agentOptions"];
  onClose: () => void;
  onSplit: (input: { parentId: string; column: Column; subCards: SubCardDraft[] }) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const nextKey = useRef(3);
  const defaultAgent = card.agent ?? "";
  const defaultColumn: Column = card.column === "waiting" || card.column === "done" ? "backlog" : card.column;
  const [column, setColumn] = useState<Column>(defaultColumn);
  const [rows, setRows] = useState<DraftRow[]>(() =>
    existingCount > 0
      ? [{ key: 1, title: "", agent: defaultAgent, request: "" }]
      : [
          { key: 1, title: "", agent: defaultAgent, request: "" },
          { key: 2, title: "", agent: defaultAgent, request: "" },
        ],
  );
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  const inheritedParts = [
    card.area,
    project?.name && project.name !== card.area ? project.name : null,
    card.priority ? `${card.priority} priority` : null,
    card.due ? `Due ${card.due}` : null,
  ].filter(Boolean);

  const updateRow = (key: number, patch: Partial<Omit<DraftRow, "key">>) => {
    setRows(current => current.map(row => (row.key === key ? { ...row, ...patch } : row)));
  };

  const addRow = () => {
    if (rows.length >= 20) return;
    setRows(current => [...current, { key: nextKey.current++, title: "", agent: defaultAgent, request: "" }]);
  };

  const removeRow = (key: number) => {
    if (rows.length <= 1) return;
    setRows(current => current.filter(row => row.key !== key));
  };

  const close = () => {
    dialog.current?.close();
    onClose();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await onSplit({
        parentId: card.id,
        column,
        subCards: rows.map(row => ({
          title: row.title,
          agent: row.agent || null,
          request: row.agent ? row.request : "",
        })),
      });
      close();
    } catch (x) {
      setErr((x as Error).message);
      setBusy(false);
    }
  };

  const canSubmit = !busy && rows.length > 0 && rows.every(row => row.title.trim().length > 0);

  return (
    <dialog
      ref={dialog}
      className="card-edit-dialog split-dialog"
      aria-labelledby="split-card-title"
      onCancel={e => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <form className="card newcard" onSubmit={submit} aria-label={existingCount ? "Add sub cards" : "Split card into sub cards"}>
        <div className="split-header">
          <strong id="split-card-title">{existingCount ? "Add sub cards" : "Split into sub cards"}</strong>
          <p className="split-parent-summary">
            From &ldquo;{card.title}&rdquo;
            {inheritedParts.length > 0 && ` · inherits ${inheritedParts.join(", ")}`}
          </p>
        </div>

        <div className="nc-row">
          <label>
            Column{" "}
            <select value={column} disabled={busy} onChange={e => setColumn(e.target.value as Column)}>
              <option value="backlog">Backlog</option>
              <option value="week">This week</option>
              <option value="doing">In progress</option>
            </select>
          </label>
        </div>

        <div className="split-rows">
          {rows.map((row, index) => (
            <div key={row.key} className="split-row">
              <div className="split-row-head">
                <span>Sub card {index + 1}</span>
                {rows.length > 1 && (
                  <button
                    type="button"
                    className="ghost kicon"
                    disabled={busy}
                    onClick={() => removeRow(row.key)}
                    aria-label={`Remove sub card ${index + 1}`}
                    title="Remove sub card"
                  >
                    ×
                  </button>
                )}
              </div>
              <div className="split-row-fields">
                <input
                  autoFocus={index === 0}
                  className="nc-title"
                  aria-label={`Sub card ${index + 1} title`}
                  placeholder={`Sub card ${index + 1} title`}
                  value={row.title}
                  disabled={busy}
                  onChange={e => updateRow(row.key, { title: e.target.value })}
                />
                <label className="kselect">
                  Agent{" "}
                  <select
                    aria-label={`Sub card ${index + 1} agent`}
                    value={row.agent}
                    disabled={busy}
                    onChange={e =>
                      updateRow(row.key, {
                        agent: agentOptions.find(x => x.value === e.target.value)?.value ?? "",
                      })
                    }
                  >
                    <option value="">None (it&apos;s mine)</option>
                    {row.agent && !agentOptions.some(x => x.value === row.agent) && <option>{row.agent}</option>}
                    {agentOptions.map(({ value, label }) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {row.agent && (
                <textarea
                  aria-label={`Sub card ${index + 1} request`}
                  placeholder="Instructions for this sub card's agent (optional)"
                  value={row.request}
                  disabled={busy}
                  onChange={e => updateRow(row.key, { request: e.target.value })}
                  rows={2}
                />
              )}
            </div>
          ))}
        </div>

        {err && (
          <div className="sub" role="alert" style={{ color: "var(--critical)" }}>
            {err}
          </div>
        )}

        <div className="nc-actions split-actions">
          <button type="button" className="ghost" disabled={busy || rows.length >= 20} onClick={addRow}>
            + Add sub card
          </button>
          <span className="spacer" />
          <button type="button" className="ghost" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={!canSubmit}>
            {existingCount
              ? busy
                ? "Adding…"
                : `Add ${rows.length} sub ${rows.length === 1 ? "card" : "cards"}`
              : busy
                ? "Splitting…"
                : `Split into ${rows.length} sub ${rows.length === 1 ? "card" : "cards"}`}
          </button>
        </div>
      </form>
    </dialog>
  );
}
