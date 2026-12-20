"use client";

import { useRef } from "react";
import type { BoardNotification } from "@/lib/board-notifications";
import styles from "./BoardNotifications.module.css";

const labels = {
  "agent-finished": "Agent finished",
  "pr-merged": "PR merged",
  comment: "New comment",
};
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export default function BoardNotifications({ notices, cardIds, onRead, onOpenCard }: {
  notices: BoardNotification[];
  cardIds: ReadonlyMap<string, unknown>;
  onRead: (id?: string) => void;
  onOpenCard: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const unread = notices.filter(notice => !notice.read).length;
  return (
    <>
      <button type="button" className={`ghost ${styles.trigger}`} aria-haspopup="dialog"
        aria-label={`Notifications (${unread} unread)`} onClick={() => dialog.current?.showModal()}>
        <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" />
        </svg>
        {unread > 0 && <span className={styles.badge} aria-hidden="true">{unread}</span>}
      </button>
      <dialog ref={dialog} className={styles.panel} aria-labelledby="board-notifications-title"
        onKeyDown={event => event.stopPropagation()}>
        <header className={styles.header}>
          <div>
            <h2 id="board-notifications-title">Notifications</h2>
            <p>{unread ? `${unread} unread` : "You're caught up"}</p>
          </div>
          <button type="button" className="ghost" onClick={() => dialog.current?.close()}>Close</button>
        </header>
        {notices.length > 0 ? (
          <>
            <ol className={styles.list}>
              {notices.map(notice => (
                <li key={notice.id} className={styles.row} data-unread={!notice.read}>
                  <span className={styles.kind}>{labels[notice.kind]}{!notice.read && <span className={styles.unread}> · Unread</span>}</span>
                  {cardIds.has(notice.cardId) ? (
                    <button type="button" className={styles.cardLink} onClick={() => {
                      onRead(notice.id);
                      dialog.current?.close();
                      onOpenCard(notice.cardId);
                    }}>{notice.title}</button>
                  ) : <strong>{notice.title}</strong>}
                  <time dateTime={notice.at}>{dateFormat.format(new Date(notice.at))}</time>
                </li>
              ))}
            </ol>
            <footer className={styles.footer}>
              <button type="button" className="ghost" disabled={!unread} onClick={() => onRead()}>Mark all as read</button>
            </footer>
          </>
        ) : <p className={styles.empty}>Agent results, merged PRs, and new card comments will show up here.</p>}
      </dialog>
    </>
  );
}
