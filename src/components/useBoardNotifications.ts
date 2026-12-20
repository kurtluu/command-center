"use client";

import { useCallback, useEffect, useState } from "react";
import { appendBoardNotifications, NOTIFICATION_LIMIT, type BoardNotification } from "@/lib/board-notifications";

const storageKey = "cc-board-notifications-v1";

function storedNotices(): BoardNotification[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (!Array.isArray(stored)) return [];
    return stored.filter(notice => notice && typeof notice.id === "string" && typeof notice.cardId === "string"
      && typeof notice.title === "string" && typeof notice.read === "boolean"
      && ["agent-finished", "pr-merged", "comment"].includes(notice.kind)
      && typeof notice.at === "string" && Number.isFinite(Date.parse(notice.at))).slice(0, NOTIFICATION_LIMIT);
  } catch {
    return [];
  }
}

export function useBoardNotifications() {
  const [notices, setNotices] = useState(storedNotices);

  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(notices)); } catch { /* in-memory inbox */ }
  }, [notices]);

  const addNotices = useCallback((incoming: BoardNotification[]) => {
    if (incoming.length) setNotices(current => appendBoardNotifications(current, incoming));
  }, []);
  const markRead = (id?: string) => setNotices(current =>
    current.map(notice => !notice.read && (!id || notice.id === id) ? { ...notice, read: true } : notice));

  return { notices, addNotices, markRead };
}
