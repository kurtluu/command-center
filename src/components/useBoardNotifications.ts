"use client";

import { useCallback, useEffect, useState } from "react";
import { mergeBoardNotifications, NOTIFICATION_LIMIT, type BoardNotification } from "@/lib/board-notifications";

const storageKey = "cc-board-notifications-v1";

function parseNotices(raw: string | null): BoardNotification[] {
  try {
    const stored: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(stored)) return [];
    return stored.filter(notice => notice && typeof notice.id === "string" && typeof notice.cardId === "string"
      && typeof notice.title === "string" && typeof notice.read === "boolean"
      && ["agent-finished", "pr-merged", "comment"].includes(notice.kind)
      && typeof notice.at === "string" && Number.isFinite(Date.parse(notice.at))).slice(0, NOTIFICATION_LIMIT);
  } catch {
    return [];
  }
}

function storedNotices(): BoardNotification[] {
  try { return parseNotices(localStorage.getItem(storageKey)); }
  catch { return []; }
}

export function useBoardNotifications() {
  const [notices, setNotices] = useState(storedNotices);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === storageKey && event.storageArea === localStorage && event.newValue !== null) {
        setNotices(current => mergeBoardNotifications(current, parseNotices(event.newValue)));
      }
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      const merged = JSON.stringify(mergeBoardNotifications(parseNotices(raw), notices));
      if (merged !== raw) localStorage.setItem(storageKey, merged);
    } catch { /* in-memory inbox */ }
  }, [notices]);

  const addNotices = useCallback((incoming: BoardNotification[]) => {
    if (incoming.length) setNotices(current => mergeBoardNotifications(current, incoming));
  }, []);
  const markRead = (id?: string) => setNotices(current =>
    current.map(notice => !notice.read && (!id || notice.id === id) ? { ...notice, read: true } : notice));

  return { notices, addNotices, markRead };
}
