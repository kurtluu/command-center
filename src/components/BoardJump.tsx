import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { findBoardCards } from "@/lib/board-search";
import type { Board, Card, Project } from "@/lib/board-shared";
import styles from "./BoardSearch.module.css";

export default function BoardJump({ cards, columns, projects, onClose, onJump }: {
  cards: Card[]; columns: Board["columns"]; projects: ReadonlyMap<string, Project>;
  onClose: () => void; onJump: (card: Card) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const matches = findBoardCards(cards, projects, query);
  const selected = Math.min(index, matches.length - 1);
  const active = matches[selected];
  const optionId = (card: Card) => `${id}-${card.id}`;

  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    input.current?.focus();
    return () => el?.close();
  }, []);

  useEffect(() => {
    const option = dialog.current?.querySelector('[aria-selected="true"]');
    option?.scrollIntoView({ block: "nearest" });
  }, [active?.id]);

  const close = (card?: Card) => {
    dialog.current?.close();
    if (card) onJump(card); else onClose();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || !matches.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setIndex((selected + step + matches.length) % matches.length);
    }
    if (e.key === "Enter") { e.preventDefault(); close(active); }
  };

  return (
    <dialog ref={dialog} className={styles.jump} aria-labelledby={`${id}-title`}
      onCancel={e => { e.preventDefault(); close(); }}>
      <div className={styles.jumpHead}>
        <h2 id={`${id}-title`}>Jump to card</h2>
        <button type="button" className="ghost" onClick={() => close()}>Close <kbd>Esc</kbd></button>
      </div>
      <input ref={input} type="text" role="combobox" aria-label="Find a card on the whole board"
        aria-autocomplete="list" aria-expanded="true" aria-controls={`${id}-results`}
        aria-activedescendant={active ? optionId(active) : undefined}
        placeholder="Search all cards…" value={query}
        onChange={e => { setQuery(e.target.value); setIndex(0); }} onKeyDown={onKeyDown} />
      <ul id={`${id}-results`} role="listbox" aria-label="Matching cards">
        {matches.map((card, i) => (
          <li key={card.id} id={optionId(card)} role="option" aria-selected={i === selected}
            onMouseDown={e => e.preventDefault()} onClick={() => close(card)}>
            <span>{card.title}</span>
            <small>{[columns.find(col => col.id === card.column)?.name,
              card.projectId ? projects.get(card.projectId)?.name ?? card.area : card.area,
              card.subtitle].filter(Boolean).join(" · ")}</small>
          </li>
        ))}
      </ul>
      {!matches.length && <p role="status">No matching cards.</p>}
      <p className={styles.hint}><kbd>↑</kbd> <kbd>↓</kbd> to select <kbd>Enter</kbd> to jump</p>
    </dialog>
  );
}
