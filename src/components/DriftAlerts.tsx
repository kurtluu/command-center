"use client";
import { useEffect, useState } from "react";
import type { alertSettings, LogEntry } from "@/lib/alerts";
import { POLL_MS } from "./shell";

type Snapshot = {
  settings: ReturnType<typeof alertSettings>;
  snoozedUntil: number | null;
  recent: LogEntry[];
};

const api = "/api/alerts";
const ruleLabels = { bedtime: "Bedtime", pace: "Pace", limit: "Daily limit", standup: "Morning standup" };
const statusLabels = { sent: "Sent", "dry-run": "Dry run", failed: "Failed" };

export function DriftAlerts({ tz }: { tz: string }) {
  const [data, setData] = useState<Snapshot | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [updateError, setUpdateError] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (saving) return;
    let pending: AbortController | undefined;
    const load = async () => {
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      try {
        const res = await fetch(`${api}?view=history`, { cache: "no-store", signal: controller.signal });
        if (!res.ok) throw new Error("Could not load drift alerts.");
        const snapshot: Snapshot = await res.json();
        if (!controller.signal.aborted) { setData(snapshot); setLoadError(false); }
      } catch {
        if (!controller.signal.aborted) setLoadError(true);
      }
    };
    void load();
    const poll = setInterval(load, POLL_MS);
    window.addEventListener("focus", load);
    return () => {
      pending?.abort();
      clearInterval(poll);
      window.removeEventListener("focus", load);
    };
  }, [saving]);

  const until = data?.snoozedUntil ?? null;
  const stamp = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  const status = data && (!data.settings.enabled ? "Not configured" : until !== null
    ? `Snoozed until ${stamp.format(until)}`
    : data.settings.dryRun ? "Dry run · no texts sent" : "iMessage alerts on");

  async function toggleSnooze() {
    setSaving(true);
    setUpdateError(false);
    try {
      const res = await fetch(api, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ snooze: until === null }),
      });
      if (!res.ok) throw new Error("Could not update snooze.");
      const { snoozedUntil }: Pick<Snapshot, "snoozedUntil"> = await res.json();
      setData(current => current && { ...current, snoozedUntil });
    } catch {
      setUpdateError(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card span-12 drift-alerts" id="drift-alerts" aria-labelledby="drift-alerts-title">
      <div className="drift-head">
        <div>
          <h2 id="drift-alerts-title">Drift Alerts</h2>
          <p className="sub">Recent bedtime, pace, daily limit, and morning standup alerts</p>
        </div>
        <div className="drift-controls">
          {status && <span className="sub" role="status">{status}</span>}
          {data?.settings.enabled && (
            <button type="button" className="ghost" disabled={saving || loadError} onClick={toggleSnooze}>
              {until === null ? "Snooze for 24h" : "Resume alerts"}
            </button>
          )}
        </div>
      </div>
      {loadError && <p className="sub" role="alert">Could not refresh drift alerts.</p>}
      {updateError && <p className="sub" role="alert">Could not update the snooze. Try again.</p>}
      {!data && !loadError && <p className="sub">Loading alerts…</p>}
      {data && (data.recent.length ? (
        <ul className="drift-log" aria-label="Recent drift alerts" tabIndex={0}>
          {data.recent.map((entry, i) => (
            <li key={`${entry.key}-${entry.at}-${i}`}>
              <div className="drift-entry">
                <strong>{ruleLabels[entry.rule]}</strong>
                <span className={`tag ${entry.status === "sent" ? "live" : ""}`}>{statusLabels[entry.status]}</span>
                <time dateTime={new Date(entry.at).toISOString()}>{stamp.format(entry.at)}</time>
              </div>
              <div>{entry.text}</div>
            </li>
          ))}
        </ul>
      ) : <p className="sub">No drift alerts logged yet.</p>)}
    </section>
  );
}
