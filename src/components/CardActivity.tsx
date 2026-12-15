"use client";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { COMMENT_LIMIT, type CardActivity as Entry } from "@/lib/board-shared";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

async function readResponse<T>(res: Response): Promise<T> {
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || res.statusText);
  return json;
}

export default function CardActivity({ id, fetchedAt }: { id: string; fetchedAt: number }) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [postError, setPostError] = useState("");
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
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

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!text.trim() || saving) return;
    setSaving(true);
    setPostError("");
    try {
      const next = await readResponse<Entry[]>(await fetch("/api/board/activity", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, text }),
      }));
      pendingLoad.current?.abort();
      setEntries(next);
      setLoadError("");
      setText("");
    } catch (e) {
      setPostError((e as Error).message);
    } finally {
      setSaving(false);
    }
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
              {entry.kind === "result" && entry.file && <ArchivedResult id={id} entryId={entry.id} />}
            </li>
          ))}
        </ol>
      )}
      <form onSubmit={submit} className="kcomment">
        <textarea aria-label="Comment" placeholder="Write a comment…" rows={2} maxLength={COMMENT_LIMIT} value={text}
          disabled={saving} onChange={event => setText(event.target.value)} />
        <button type="submit" className="ghost" disabled={saving || !text.trim()}>{saving ? "Adding…" : "Add comment"}</button>
        {postError && <p className="kreq" role="alert">{postError}</p>}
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
