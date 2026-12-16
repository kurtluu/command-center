import { useEffect, useId, useState } from "react";
import { resultMarkdown } from "@/lib/agent-result";
import type { BoardRun } from "@/lib/board-runs";
import { AgentMarkdown } from "./AgentResultDialog";

async function readRuns<T>(query: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(`/api/board/runs${query}`, { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Could not read saved runs");
  return response.json();
}

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const time = (value: string) => <time dateTime={value}>{timeFormat.format(new Date(value))}</time>;

export default function BoardRunHistory({ fetchedAt, onClose }: { fetchedAt: number; onClose: () => void }) {
  const titleId = useId();
  const [runs, setRuns] = useState<BoardRun[] | null>(null);
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    readRuns<BoardRun[]>("", controller.signal).then(result => {
      if (!controller.signal.aborted) {
        setRuns(result);
        setError(false);
      }
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [fetchedAt]);

  return (
    <section className="run-history" aria-labelledby={titleId}>
      <header className="result-header">
        <div>
          <div className="result-label">Agent runs</div>
          <h2 id={titleId}>Run history</h2>
        </div>
        <button className="ghost" onClick={onClose}>Close history</button>
      </header>
      <div className="run-history-body">
        {error && <p role="alert">Could not load run history.</p>}
        {!error && !runs && <p role="status">Loading run history…</p>}
        {!error && runs?.length === 0 && <p>No saved runs yet.</p>}
        {!!runs?.length && <ul className="run-history-list">
          {runs.map(run => (
            <li key={run.file}>
              <div className="run-history-row">
                <div>
                  <strong>{run.title}</strong>
                  <div className="run-history-meta">{run.agent} <span aria-hidden="true">·</span> <span className="run-history-status">{run.status}</span></div>
                  <div className="run-history-meta">Started {time(run.started)} <span aria-hidden="true">·</span> Ended {time(run.finished)}</div>
                </div>
                <button className="ghost" aria-expanded={selected === run.file} onClick={() => setSelected(selected === run.file ? null : run.file)}>
                  {selected === run.file ? "Hide output" : "View output"}
                </button>
              </div>
              {selected === run.file && <RunOutput file={run.file} />}
            </li>
          ))}
        </ul>}
      </div>
    </section>
  );
}

function RunOutput({ file }: { file: string }) {
  const [result, setResult] = useState<{ markdown: string } | { error: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    readRuns<{ text: string }>(`?file=${encodeURIComponent(file)}`, controller.signal).then(({ text }) => {
      if (!controller.signal.aborted) setResult({ markdown: resultMarkdown(text) });
    }).catch(() => { if (!controller.signal.aborted) setResult({ error: "Could not load the saved output." }); });
    return () => controller.abort();
  }, [file]);
  return (
    <div className="run-history-output">
      {result && "markdown" in result && result.markdown
        ? <AgentMarkdown markdown={result.markdown} />
        : <p role="status">{!result ? "Loading output…" : "error" in result ? result.error : "This run had no output."}</p>}
    </div>
  );
}
