"use client";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { COMMENT_LIMIT, type CardActivity as Entry } from "@/lib/board-shared";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

async function readResponse<T>(res: Response): Promise<T> {
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || res.statusText);
  return json;
}

export default function CardActivity({ id, fetchedAt, onComment }: { id: string; fetchedAt: number; onComment: () => void }) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [writeError, setWriteError] = useState("");
  const [text, setText] = useState("");
  const [saving, setSaving] = useState<"POST" | "DELETE" | null>(null);
  const pendingLoad = useRef<AbortController>(null);
  useEffect(() => {
    const load = new AbortController();
    pendingLoad.current = load;
    async function refresh() {
      try {
        const next = await readResponse<Entry[]>(await fetch(`/api/board/activity?id=${encodeURIComponent(id)}`, {
          cache: "no-store", signal: load.signal,
        }));
        if (!load.signal.aborted) { setEntries(next); setLoadError(""); }
      } catch (e) {
        if (!load.signal.aborted) setLoadError((e as Error).message);
      }
    }
    refresh();
    return () => load.abort();
  }, [id, fetchedAt]);

  async function write(method: "POST" | "DELETE", body: { text: string } | { entryId: string }) {
    setSaving(method);
    setWriteError("");
    try {
      const next = await readResponse<Entry[]>(await fetch("/api/board/activity", {
        method, headers: { "content-type": "application/json" }, body: JSON.stringify({ id, ...body }),
      }));
      pendingLoad.current?.abort();
      setEntries(next);
      setLoadError("");
      if (method === "POST") { setText(""); onComment(); }
    } catch (e) {
      setWriteError((e as Error).message);
    } finally {
      setSaving(null);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (text.trim() && !saving) void write("POST", { text });
  }

  function remove(entryId: string) {
    if (!saving && window.confirm("Delete this comment?")) void write("DELETE", { entryId });
  }

  return (
    <section className="kactivity" aria-label="Activity history">
      <h4>Activity history</h4>
      {loadError ? <p className="kreq" role="alert">Couldn&apos;t load activity: {loadError}</p>
        : !entries ? <p className="kreq" role="status">Loading activity…</p>
        : entries.length === 0 ? <p className="kreq">No activity yet.</p> : null}
      {entries && entries.length > 0 && (
        <ol className="kactivity-list">
          {entries.map(entry => (
            <li key={entry.id}>
              <b>{entry.kind === "comment" ? "Comment" : entry.kind === "status" ? "Status changed" : "Agent result"}</b>
              <time dateTime={entry.at}>{dateFormat.format(new Date(entry.at))}</time>
              <p className="kreq">{entry.kind === "status" ? `${entry.from} → ${entry.to}` : entry.text}</p>
              {entry.kind === "comment" && (
                <button type="button" className="ghost danger" disabled={saving !== null} onClick={() => remove(entry.id)}>Delete comment</button>
              )}
              {entry.kind === "result" && entry.file && <ArchivedResult id={id} entryId={entry.id} />}
            </li>
          ))}
        </ol>
      )}
      <form onSubmit={submit} className="kcomment">
        <textarea aria-label="Comment" placeholder="Write a comment…" rows={2} maxLength={COMMENT_LIMIT} value={text}
          disabled={saving !== null} onChange={event => setText(event.target.value)} />
        <button type="submit" className="ghost" disabled={saving !== null || !text.trim()}>{saving === "POST" ? "Adding…" : "Add comment"}</button>
        {writeError && <p className="kreq" role="alert">{writeError}</p>}
      </form>
    </section>
  );
}

function ArchivedResult({ id, entryId }: { id: string; entryId: string }) {
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  async function load() {
    if (loading || result !== null) return;
    setLoading(true);
    setError("");
    try {
      const json = await readResponse<{ text: string }>(await fetch(`/api/board/result?id=${encodeURIComponent(id)}&entry=${encodeURIComponent(entryId)}`));
      setResult(json.text);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  return (
    <details onToggle={e => { if (e.currentTarget.open) load(); }}>
      <summary>Full result</summary>
      {result !== null ? <pre className="kfull">{result}</pre> : error ? <p className="kreq" role="alert">{error}</p> : <p>Loading result…</p>}
    </details>
  );
}
