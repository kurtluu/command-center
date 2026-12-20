"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { COLUMNS, PRIORITIES, type Board } from "@/lib/board-shared";
import { DEFAULT_RECURRENCE_TIME, RECURRENCE_DAYS, RECURRENCE_FREQUENCIES, recurrenceLabel, type CardTemplate, type RecurrenceFrequency, type RecurringCard } from "@/lib/board-templates-shared";
import styles from "./BoardTemplatesDialog.module.css";

type Props = Pick<Board, "areas" | "projects" | "agentOptions"> & {
  onClose: () => void;
  onUseTemplate: (template: CardTemplate) => void;
  onCardCreated: () => void;
};
type Tab = "templates" | "recurring";

async function request<T>(tab: Tab, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`/api/board/${tab}`, {
    method, cache: "no-store",
    ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || response.statusText);
  return data;
}

const columnName = (column: CardTemplate["column"]) => COLUMNS.find(item => item.id === column)?.name;
const frequencyName: Record<RecurrenceFrequency, string> = {
  daily: "Daily", weekdays: "Weekdays", weekly: "Weekly", biweekly: "Every two weeks", monthly: "Monthly",
};

export default function BoardTemplatesDialog({ areas, projects, agentOptions, onClose, onUseTemplate, onCardCreated }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<Tab>("templates");
  const [templates, setTemplates] = useState<CardTemplate[]>();
  const [recurring, setRecurring] = useState<RecurringCard[]>();
  const [timeZone, setTimeZone] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    let ignore = false;
    async function load() {
      try {
        if (tab === "templates") {
          const data = await request<{ templates: CardTemplate[] }>(tab);
          if (!ignore) setTemplates(data.templates);
        } else {
          const data = await request<{ recurring: RecurringCard[]; timeZone: string }>(tab);
          if (!ignore) {
            setRecurring(data.recurring);
            setTimeZone(data.timeZone);
          }
        }
      } catch (err) {
        if (!ignore) setError((err as Error).message);
      }
    }
    void load();
    return () => { ignore = true; };
  }, [tab, reload]);

  const close = () => {
    dialog.current?.close();
    onClose();
  };
  const changeTab = (next: Tab) => {
    if (next === tab) return;
    setTab(next);
    setAdding(false);
    setError("");
    setNotice("");
  };
  const mutate = async (method: string, body: unknown, after?: () => void) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(tab, method, body);
      setReload(value => value + 1);
      after?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const isRecurring = tab === "recurring";
  const newLabel = isRecurring ? "+ New recurring card" : "+ New template";
  const loading = isRecurring ? !recurring : !templates;

  return (
    <dialog ref={dialog} className="card-edit-dialog" aria-labelledby="board-templates-title"
      onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
      <div className="card newcard">
        <div className={styles.heading}>
          <h2 id="board-templates-title">Card templates and recurrence</h2>
          <button type="button" className="ghost" onClick={close} disabled={busy}>Close</button>
        </div>
        <div className="nc-actions" role="group" aria-label="Card presets">
          <button type="button" className={isRecurring ? "ghost" : "primary"} aria-pressed={!isRecurring}
            disabled={busy} onClick={() => changeTab("templates")}>Templates</button>
          <button type="button" className={isRecurring ? "primary" : "ghost"} aria-pressed={isRecurring}
            disabled={busy} onClick={() => changeTab("recurring")}>Recurring</button>
        </div>
        {isRecurring && timeZone && <p className="split-parent-summary">Schedules use the board server’s time zone: {timeZone.replaceAll("_", " ")}.</p>}
        {error && <p className="sub" role="alert" style={{ color: "var(--critical)" }}>{error}</p>}
        {notice && <p className="split-parent-summary" role="status">{notice}</p>}
        {loading && (error
          ? <div><button type="button" className="ghost" onClick={() => { setError(""); setReload(value => value + 1); }}>Retry</button></div>
          : <p className="split-parent-summary" role="status">Loading…</p>)}
        {!isRecurring && templates && <ul className={styles.items}>
          {templates.map(template => {
            const fields = [
              template.builtin && "Built-in", columnName(template.column), template.priority && `${template.priority} priority`,
              template.agent, template.area, projects.find(project => project.id === template.projectId)?.name,
            ].filter(Boolean);
            return <li key={template.id} className={`split-row ${styles.item}`}>
              <div>
                <strong>{template.name}</strong>
                <p className="split-parent-summary">{[template.title.trim() !== template.name ? template.title : null, ...fields].filter(Boolean).join(" · ")}</p>
              </div>
              <div className="nc-actions">
                <button type="button" className="ghost" aria-label={`Use ${template.name}`} disabled={busy}
                  onClick={() => { dialog.current?.close(); onUseTemplate(template); }}>Use</button>
                {!template.builtin && <button type="button" className="ghost danger" aria-label={`Delete ${template.name}`} disabled={busy}
                  onClick={() => void mutate("DELETE", { id: template.id })}>Delete</button>}
              </div>
            </li>;
          })}
        </ul>}
        {isRecurring && recurring && (recurring.length === 0
          ? <p className="split-parent-summary">No recurring cards yet.</p>
          : <ul className={styles.items}>
            {recurring.map(rule => {
              const next = new Date(rule.nextRunAt).toLocaleString(undefined, {
                timeZone, weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
              });
              return <li key={rule.id} className={`split-row ${styles.item}`}>
                <div>
                  <strong>{rule.title}</strong>
                  <p className="split-parent-summary">{recurrenceLabel(rule)} · {columnName(rule.column)}</p>
                  <p className="split-parent-summary">{rule.enabled ? <>Next: <time dateTime={rule.nextRunAt}>{next}</time></> : "Paused"}</p>
                </div>
                <div className="nc-actions split-actions">
                  <label className="split-parent-summary">
                    <input type="checkbox" aria-label={`Enable ${rule.title}`} checked={rule.enabled} disabled={busy}
                      onChange={event => void mutate("PATCH", { id: rule.id, enabled: event.target.checked })} /> Enabled
                  </label>
                  <button type="button" className="ghost" aria-label={`Run now: ${rule.title}`} disabled={busy}
                    onClick={() => void mutate("POST", { action: "runNow", id: rule.id }, () => {
                      setNotice(`Created “${rule.title}”.`);
                      onCardCreated();
                    })}>Run now</button>
                  <button type="button" className="ghost danger" aria-label={`Delete ${rule.title}`} disabled={busy}
                    onClick={() => void mutate("DELETE", { id: rule.id })}>Delete</button>
                </div>
              </li>;
            })}
          </ul>)}
        {!loading && <div><button type="button" className="ghost" aria-expanded={adding} disabled={busy}
          onClick={() => { setAdding(value => !value); setError(""); setNotice(""); }}>{newLabel}</button></div>}
        {adding && <PresetForm key={tab} recurring={isRecurring} areas={areas} projects={projects} agentOptions={agentOptions} busy={busy}
          onSave={body => mutate("POST", body, () => setAdding(false))} />}
      </div>
    </dialog>
  );
}

function PresetForm({ recurring, areas, projects, agentOptions, busy, onSave }: Pick<Props, "areas" | "projects" | "agentOptions"> & {
  recurring: boolean;
  busy: boolean;
  onSave: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [frequency, setFrequency] = useState<RecurrenceFrequency>("weekly");
  const [area, setArea] = useState("");
  const [projectId, setProjectId] = useState("");
  const weekly = frequency === "weekly" || frequency === "biweekly";

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const input: Record<string, unknown> = Object.fromEntries(new FormData(event.currentTarget));
    if (recurring) {
      if (weekly) input.dayOfWeek = Number(input.dayOfWeek);
      if (frequency === "monthly") input.dayOfMonth = Number(input.dayOfMonth);
    }
    void onSave(input);
  };

  return <form className={`split-row ${styles.form}`} onSubmit={submit} aria-label={recurring ? "New recurring card" : "New template"}>
    {!recurring && <label>Template name <input className="nc-title" name="name" required /></label>}
    <label>Card title <input className="nc-title" name="title" required /></label>
    <div className="nc-row">
      <label>Area <select name="area" value={area} onChange={event => { setArea(event.target.value); setProjectId(""); }}>
        <option value="">None</option>{areas.map(item => <option key={item.name}>{item.name}</option>)}
      </select></label>
      <label>Project <select name="projectId" value={projectId} onChange={event => {
        const project = projects.find(item => item.id === event.target.value);
        setProjectId(event.target.value);
        if (project?.area) setArea(project.area);
      }}>
        <option value="">None</option>
        {projects.filter(item => item.id === projectId || (item.active && (!area || item.area === area))).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label>Agent <select name="agent"><option value="">None</option>
        {agentOptions.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
      </select></label>
      <label>Column <select name="column">
        {!recurring && <option value="">Default</option>}
        {COLUMNS.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label>Priority <select name="priority"><option value="">None</option>
        {PRIORITIES.map(item => <option key={item}>{item}</option>)}
      </select></label>
    </div>
    <label>Request <textarea name="request" rows={2} /></label>
    {recurring && <div className="nc-row">
      <label>Frequency <select name="frequency" value={frequency} onChange={event => setFrequency(event.target.value as RecurrenceFrequency)}>
        {RECURRENCE_FREQUENCIES.map(value => <option key={value} value={value}>{frequencyName[value]}</option>)}
      </select></label>
      {weekly && <label>Day of week <select name="dayOfWeek" defaultValue="1">
        {RECURRENCE_DAYS.map((day, index) => <option key={day} value={index}>{day}</option>)}
      </select></label>}
      {frequency === "monthly" && <label>Day of month <input className="nc-title" name="dayOfMonth" type="number" min="1" max="31" defaultValue="1" required /></label>}
      <label>Time <input name="time" type="time" defaultValue={DEFAULT_RECURRENCE_TIME} required /></label>
    </div>}
    <div className="nc-actions"><button type="submit" className="primary" disabled={busy}>{busy ? "Saving…" : recurring ? "Save recurring card" : "Save template"}</button></div>
  </form>;
}
