import { useState } from "react";
import type { BulkEdit } from "@/lib/board-bulk";
import type { Board } from "@/lib/board-shared";
import styles from "./BoardBulkBar.module.css";

export default function BoardBulkBar({ count, hidden, board, busy, onApply, onDelete, onClear }: {
  count: number; hidden: number; board: Board; busy: boolean;
  onApply: (edit: BulkEdit) => void; onDelete: () => void; onClear: () => void;
}) {
  const [edit, setEdit] = useState<BulkEdit | null>(null);
  return (
    <div className={styles.bar} role="group" aria-label="Bulk edit selected cards" aria-busy={busy}>
      <strong role="status">{busy ? `Updating ${count} selected…` : `${count} selected${hidden ? ` (${hidden} hidden by filters)` : ""}`}</strong>
      <select aria-label="Change column" disabled={busy} value={edit?.kind === "column" ? edit.column : ""}
        onChange={e => {
          const column = board.columns.find(col => col.id === e.target.value);
          setEdit(column ? { kind: "column", column: column.id } : null);
        }}>
        <option value="">Change column…</option>
        {board.columns.map(col => <option key={col.id} value={col.id}>{col.name}</option>)}
      </select>
      <select aria-label="Change agent" disabled={busy} value={edit?.kind === "agent" ? edit.agent ?? "none" : ""}
        onChange={e => {
          const agent = board.agentOptions.find(option => option.value === e.target.value);
          setEdit(agent ? { kind: "agent", agent: agent.value } : e.target.value === "none" ? { kind: "agent", agent: null } : null);
        }}>
        <option value="">Change agent…</option>
        <option value="none">No agent</option>
        {board.agentOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
      <select aria-label="Change project" disabled={busy} value={edit?.kind === "project" ? edit.project?.id ?? "none" : ""}
        onChange={e => {
          const project = board.projects.find(item => item.id === e.target.value);
          setEdit(project ? { kind: "project", project } : e.target.value === "none" ? { kind: "project", project: null } : null);
        }}>
        <option value="">Change project…</option>
        <option value="none">No project</option>
        {board.projects.filter(project => project.active).map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
      </select>
      <button type="button" className="ghost" disabled={busy || !edit} onClick={() => {
        if (edit) { onApply(edit); setEdit(null); }
      }}>Apply</button>
      <button type="button" className="ghost danger" disabled={busy} onClick={onDelete}>Delete selected</button>
      <button type="button" className="ghost" disabled={busy} onClick={onClear}>Clear selection</button>
    </div>
  );
}
