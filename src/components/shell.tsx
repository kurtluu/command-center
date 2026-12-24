"use client";
import { useCallback, useEffect, useState } from "react";

// Pieces shared by the week and day pages: theme, polling, URL state, the header's view switch and sync pill.
// The view switch uses plain links (a full page load), so each page reads its ?week= / ?date= fresh.

export const POLL_MS = 2 * 60_000;

export function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)}h ago`;
}

export function useTheme() {
  const [theme, setTheme] = useState<"dark" | "light">(() => (typeof window !== "undefined" && localStorage.getItem("cc-theme") === "light" ? "light" : "dark"));
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem("cc-theme", theme); }, [theme]);
  return [theme, () => setTheme(t => (t === "dark" ? "light" : "dark"))] as const;
}

/**
 * A page parameter kept in the URL (?week= / ?date=), so reloading or sharing the link opens the same view.
 * The first render (server and client alike) is the loading skeleton, so reading `location` lazily is safe.
 */
export function useUrlParam(name: string) {
  const [value, setValue] = useState<string | null>(() => (typeof window !== "undefined" ? new URLSearchParams(window.location.search).get(name) : null));
  useEffect(() => {
    const url = new URL(window.location.href);
    if (value) url.searchParams.set(name, value); else url.searchParams.delete(name);
    window.history.replaceState(null, "", url);
  }, [name, value]);
  return [value, setValue] as const;
}

/** Fetches JSON from `url`, again every 2 minutes and whenever the tab gets focus. Keeps the last good data on error. */
export function usePolled<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, tick] = useState(0);
  const load = useCallback(() => {
    let alive = true;
    fetch(url, { cache: "no-store" })
      .then(async res => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || res.statusText);
        if (alive) { setData(json); setError(null); }
      })
      .catch(e => { if (alive) setError((e as Error).message); });
    return () => { alive = false; };
  }, [url]);
  useEffect(() => {
    const cancel = load();
    const id = setInterval(load, POLL_MS);
    const t = setInterval(() => tick(x => x + 1), 30_000); // keeps "synced N min ago" fresh
    const onFocus = () => { load(); };
    window.addEventListener("focus", onFocus);
    return () => { cancel(); clearInterval(id); clearInterval(t); window.removeEventListener("focus", onFocus); };
  }, [load]);
  return { data, error };
}

export function ViewSwitch({ view, weekHref = "/", dayHref = "/day" }: { view: "week" | "day" | "board" | "roadmap" | "agents"; weekHref?: string; dayHref?: string }) {
  return (
    <span className="switch" role="tablist" aria-label="View">
      <a href={weekHref} className={view === "week" ? "on" : ""} role="tab" aria-selected={view === "week"} title="Week view (w)">Week</a>
      <a href={dayHref} className={view === "day" ? "on" : ""} role="tab" aria-selected={view === "day"} title="Day view (d)">Day</a>
      <a href="/board" className={view === "board" ? "on" : ""} role="tab" aria-selected={view === "board"} title="Board (b)">Board</a>
      <a href="/roadmap" className={view === "roadmap" ? "on" : ""} role="tab" aria-selected={view === "roadmap"}>Roadmap</a>
      <a href="/agents" className={view === "agents" ? "on" : ""} role="tab" aria-selected={view === "agents"}>Agents</a>
    </span>
  );
}

export function SyncPill({ error, source, fetchedAt }: { error: string | null; source: "google" | "fixture"; fetchedAt: number }) {
  return (
    <span className={`pill ${error ? "err" : source === "fixture" ? "warn" : ""}`}>
      <span className="dot" />
      {error ? `Sync failed · showing data from ${ago(fetchedAt)}` : source === "google" ? `Calendar synced · ${ago(fetchedAt)}` : "Sample data (calendar export)"}
    </span>
  );
}
