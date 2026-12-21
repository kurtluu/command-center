import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { matchBoardCommands, type BoardCommand } from "@/lib/board-commands";
import styles from "./BoardSearch.module.css";

export default function BoardCommandPalette({ commands, onClose }: {
  commands: BoardCommand[]; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const matches = matchBoardCommands(commands, query).slice(0, 50);
  const selected = Math.min(index, matches.length - 1);
  const active = matches[selected];
  const activeId = active ? `${id}-${selected}` : undefined;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    input.current?.focus();
    return () => element?.close();
  }, []);

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId, active?.id]);

  const choose = (command?: BoardCommand) => {
    dialog.current?.close();
    onClose();
    command?.run();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || !active) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setIndex((selected + step + matches.length) % matches.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(active);
    }
  };

  return (
    <dialog ref={dialog} className={styles.jump} aria-labelledby={`${id}-title`}
      onCancel={e => { e.preventDefault(); choose(); }}>
      <div className={styles.jumpHead}>
        <h2 id={`${id}-title`}>Command palette</h2>
        <button type="button" className="ghost" onClick={() => choose()}>Close <kbd>Esc</kbd></button>
      </div>
      <input ref={input} type="text" role="combobox" aria-label="Search commands and cards"
        aria-autocomplete="list" aria-expanded="true" aria-controls={`${id}-results`}
        aria-activedescendant={activeId} placeholder="Type a command or find a card…"
        value={query} onChange={e => { setQuery(e.target.value); setIndex(0); }} onKeyDown={onKeyDown} />
      <ul id={`${id}-results`} role="listbox" aria-label="Matching commands and cards">
        {matches.map((command, i) => (
          <li key={command.id} id={`${id}-${i}`} role="option" aria-selected={i === selected}
            onMouseDown={e => e.preventDefault()} onClick={() => choose(command)}>
            <span>{command.label}</span>
            <small>{command.detail}</small>
          </li>
        ))}
      </ul>
      {!matches.length && <p role="status">No matching commands or cards.</p>}
      <p className={styles.hint}><kbd>↑</kbd> <kbd>↓</kbd> to select <kbd>Enter</kbd> to run</p>
    </dialog>
  );
}
