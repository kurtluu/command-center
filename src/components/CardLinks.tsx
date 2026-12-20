import { useState } from "react";
import { findCardById, normalizeCardId, type Card, type CardLinkKind, type CardLinks } from "@/lib/board-shared";
import styles from "./CardLinks.module.css";

const relationships = [
  { kind: "blocked_by", key: "blockedBy", label: "Blocked by" },
  { kind: "blocks", key: "blocks", label: "Blocks" },
  { kind: "duplicate", key: "duplicates", label: "Duplicates" },
] as const satisfies { kind: CardLinkKind; key: keyof CardLinks; label: string }[];

export default function CardLinks({ card, cardsById, onJump, onChanged }: {
  card: Card;
  cardsById: Map<string, Card>;
  onJump: (card: Card) => void;
  onChanged: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [kind, setKind] = useState<CardLinkKind>("blocked_by");
  const [toId, setToId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const choices = editing ? [...cardsById.values()]
    .filter(other => other.id !== card.id && other.source !== "app")
    .sort((a, b) => a.title.localeCompare(b.title)) : [];

  async function changeLink(method: "POST" | "DELETE", target: string, relation: CardLinkKind) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/board/links", {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fromId: card.id, toId: target, kind: relation }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || res.statusText);
      }
      await onChanged();
      if (method === "POST") {
        setEditing(false);
        setToId("");
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.links} aria-label="Card links">
      {relationships.map(({ kind, key, label }) => {
        const ids = card.links?.[key];
        if (!ids?.length) return null;
        return (
          <div key={kind} className={styles.row}>
            <span className={styles.label}>{label}</span>
            <ul className={styles.chips}>
              {ids.map(id => {
                const linked = findCardById(id, cardsById);
                const title = linked?.title ?? "Card not on board";
                const done = kind === "blocked_by" && linked?.column === "done";
                return (
                  <li key={normalizeCardId(id)} className={`${styles.chip} ${done ? styles.done : ""}`}>
                    {linked
                      ? <button type="button" className={styles.jump} onClick={() => onJump(linked)} title={title}>
                        {done && <span aria-label="Done">✓ </span>}{title}
                      </button>
                      : <span className={styles.jump}>{title}</span>}
                    <button type="button" className={styles.remove} aria-label={`Remove ${label.toLowerCase()} link to ${title}`}
                      disabled={busy} onClick={() => void changeLink("DELETE", id, kind)}>×</button>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
      {editing ? (
        <form className={styles.form} onSubmit={e => { e.preventDefault(); if (toId && !busy) void changeLink("POST", toId, kind); }}>
          <select aria-label="Relationship" value={kind} disabled={busy} onChange={e => setKind(e.target.value as CardLinkKind)}>
            {relationships.map(({ kind, label }) => <option key={kind} value={kind}>{kind === "duplicate" ? "Duplicate of" : label}</option>)}
          </select>
          <select aria-label="Linked card" value={toId} disabled={busy || !choices.length} onChange={e => setToId(e.target.value)}>
            <option value="">{choices.length ? "Choose a card" : "No other cards"}</option>
            {choices.map(other => (
              <option key={other.id} value={other.id}>
                {other.title}{other.subtitle ? ` — ${other.subtitle}` : ""}
              </option>
            ))}
          </select>
          <div className={styles.actions}>
            <button type="submit" className="primary" disabled={!toId || busy}>Add</button>
            <button type="button" className="ghost" disabled={busy} onClick={() => { setEditing(false); setError(""); }}>Cancel</button>
          </div>
        </form>
      ) : (
        <button type="button" className="ghost" disabled={busy} onClick={() => { setEditing(true); setError(""); }}>+ Link card</button>
      )}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </section>
  );
}
