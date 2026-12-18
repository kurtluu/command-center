"use client";
import { useEffect, useState, type FormEvent } from "react";
import type { WinEntry } from "@/lib/wins";
import { shiftDays } from "./format";

type WinsResponse = { wins: WinEntry[]; dayCount: number; weekCount: number; monthCount: number };

export function useWins(date: string, week: string) {
  const month = date.slice(0, 7);
  const url = `/api/wins?${new URLSearchParams({ date, week, month })}`;
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ url: string; data?: WinsResponse; error?: string }>();

  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("Couldn't load wins.");
        const data: WinsResponse = await response.json();
        if (!controller.signal.aborted) setResult({ url, data });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ url, error: "Couldn't load wins." });
      });
    return () => controller.abort();
  }, [url, revision]);

  return { data: result?.url === url ? result.data : undefined, error: result?.url === url ? result.error : undefined, refresh: () => setRevision(n => n + 1) };
}

const fields = [
  ["title", "Title", "text"],
  ["date", "Date", "date"],
  ["whyItMatters", "Why it matters", "textarea"],
  ["beforeMetric", "Before", "text"],
  ["afterMetric", "After", "text"],
  ["proofUrl", "Proof URL", "url"],
  ["proofLabel", "Proof label", "text"],
  ["learning", "One-sentence learning", "textarea"],
] as const;

export function WinsLog({ view, date, week, state }: {
  view: "day" | "week"; date: string; week: string; state: ReturnType<typeof useWins>;
}) {
  const [period, setPeriod] = useState<"week" | "month">("week");
  const [editor, setEditor] = useState<WinEntry | "new" | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const weekEnd = shiftDays(week, 7);
  const month = date.slice(0, 7);
  const wins = state.data?.wins.filter(win => view === "day" ? win.date === date
    : period === "week" ? win.date >= week && win.date < weekEnd : win.date.startsWith(month + "-"));

  function openEditor(win: typeof editor) {
    setError(undefined);
    setEditor(win);
  }

  async function mutate(method: "POST" | "PATCH" | "DELETE", win?: WinEntry, form?: HTMLFormElement) {
    setPending(true);
    setError(undefined);
    try {
      const response = await fetch(win ? `/api/wins/${encodeURIComponent(win.id)}` : "/api/wins", {
        method,
        ...(form ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.fromEntries(new FormData(form))) } : {}),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(result?.error || "Couldn't save your change. Try again.");
      }
      if (method !== "DELETE" || (editor && editor !== "new" && editor.id === win?.id)) setEditor(null);
      state.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't save your change. Try again.");
    } finally {
      setPending(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || pending) return;
    if (editor === "new") void mutate("POST", undefined, event.currentTarget);
    else void mutate("PATCH", editor, event.currentTarget);
  }

  return (
    <section id="wins" className="card span-12 wins-log" aria-labelledby="wins-heading">
      <header className="wins-head">
        <div>
          <h2 id="wins-heading">{view === "day" ? "Wins log" : "Trophy shelf"}</h2>
          <p className="sub">Capture what improved, the proof, and what you learned.</p>
        </div>
        <div className="wins-actions">
          {view === "week" && (
            <div className="wins-actions" role="group" aria-label="Trophy shelf period">
              <button type="button" className="ghost" aria-pressed={period === "week"} onClick={() => setPeriod("week")}>Week</button>
              <button type="button" className="ghost" aria-pressed={period === "month"} onClick={() => setPeriod("month")}>Month</button>
            </div>
          )}
          <button type="button" className="ghost wins-add" disabled={pending || editor === "new"} onClick={() => openEditor("new")}>+ Log a win</button>
        </div>
      </header>

      {editor && (
        <form className="wins-form" key={editor === "new" ? editor : editor.id} onSubmit={save}>
          <h3>{editor === "new" ? "Log a win" : "Edit win"}</h3>
          {fields.map(([name, label, type]) => {
            const value = editor === "new" ? name === "date" ? date : "" : editor[name];
            return (
              <label key={name} className={type === "textarea" ? "wins-wide" : undefined}>
                {label}
                {type === "textarea"
                  ? <textarea name={name} rows={2} defaultValue={value} />
                  : <input name={name} type={type} required={name === "title" || name === "date"} defaultValue={value} />}
              </label>
            );
          })}
          <div className="wins-actions wins-wide">
            <button className="ghost wins-add" disabled={pending}>Save win</button>
            <button type="button" className="ghost" disabled={pending} onClick={() => openEditor(null)}>Cancel</button>
          </div>
        </form>
      )}

      {error && <p className="wins-status" role="alert">{error}</p>}
      {state.error ? (
        <p className="wins-status" role="alert">{state.error} <button type="button" className="ghost" onClick={state.refresh}>Retry</button></p>
      ) : !wins ? <p className="wins-status" role="status">Loading wins…</p>
        : wins.length === 0 ? <p className="wins-status">No wins logged for this {view === "day" ? "day" : period} yet.</p>
          : (
            <div className="wins-cards">
              {wins.map(win => (
                <article className="wins-entry" key={win.id}>
                  <div className="wins-head">
                    <div>
                      <time dateTime={win.date}>{win.date}</time>
                      <h3>{win.title}</h3>
                    </div>
                    <div className="wins-actions">
                      <button type="button" className="ghost" disabled={pending} onClick={() => openEditor(win)}>Edit</button>
                      <button type="button" className="ghost" disabled={pending} onClick={() => {
                        if (window.confirm(`Delete “${win.title}”?`)) void mutate("DELETE", win);
                      }}>Delete</button>
                    </div>
                  </div>
                  {win.whyItMatters && <p>{win.whyItMatters}</p>}
                  {(win.beforeMetric || win.afterMetric) && (
                    <dl className="wins-metrics">
                      <div><dt>Before</dt><dd>{win.beforeMetric || "—"}</dd></div>
                      <span aria-hidden="true">→</span>
                      <div><dt>After</dt><dd>{win.afterMetric || "—"}</dd></div>
                    </dl>
                  )}
                  {win.proofUrl && <p><a href={win.proofUrl} target="_blank" rel="noreferrer">{win.proofLabel || "View proof"} ↗</a></p>}
                  {win.learning && <p><strong>Learning:</strong> {win.learning}</p>}
                </article>
              ))}
            </div>
          )}
    </section>
  );
}
