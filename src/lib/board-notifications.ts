import type { Board, Card, CardActivity, NotificationActivity } from "./board-shared.ts";

export type BoardNotification = {
  id: string;
  cardId: string;
  title: string;
  kind: NotificationActivity["kind"] | "pr-merged";
  at: string;
  read: boolean;
};

export const NOTIFICATION_LIMIT = 50;

export function notificationActivity(entries: CardActivity[], card: Card): NotificationActivity[] {
  return entries.flatMap<NotificationActivity>(entry => {
    if (entry.kind === "comment") return [{ id: entry.id, at: entry.at, kind: "comment" }];
    if (card.source === "agent" && entry.kind === "status" && entry.from === "Running" && entry.reason !== "dispatched"
      && ["Waiting", "Needs review", "Done"].includes(entry.to)) {
      return [{ id: entry.id, at: entry.at, kind: "agent-finished" }];
    }
    return [];
  }).slice(0, NOTIFICATION_LIMIT);
}

export function diffBoardNotifications(previous: Board | null, next: Board): BoardNotification[] {
  if (!previous || previous.source !== next.source) return [];
  const before = new Map(previous.cards.map(card => [card.id, card]));
  const notices: BoardNotification[] = [];
  for (const card of next.cards) {
    const old = before.get(card.id);
    const add = (id: string, kind: BoardNotification["kind"], at: string) =>
      notices.push({ id, cardId: card.id, title: card.title, kind, at, read: false });

    const seen = new Set(old?.notificationActivity?.map(entry => entry.id));
    for (const entry of card.notificationActivity ?? []) {
      // A newly visible card may have old activity; only surface changes since the previous poll.
      if (!seen.has(entry.id) && Date.parse(entry.at) >= previous.fetchedAt) {
        add(entry.id, entry.kind, entry.at);
      }
    }
    const pull = card.pullRequest;
    if (old && pull?.state === "merged" && !(old.pullRequest?.url === pull.url && old.pullRequest.state === "merged")) {
      add(`pr:${card.id}:${pull.url}`, "pr-merged", new Date(next.fetchedAt).toISOString());
    }
  }
  return notices.sort((a, b) => b.at.localeCompare(a.at));
}

export function mergeBoardNotifications(current: BoardNotification[], incoming: BoardNotification[]) {
  const byId = new Map(current.map(notice => [notice.id, notice]));
  for (const notice of incoming) {
    const existing = byId.get(notice.id);
    if (!existing) byId.set(notice.id, notice);
    else if (notice.read && !existing.read) byId.set(notice.id, { ...existing, read: true });
  }
  return [...byId.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id))
    .slice(0, NOTIFICATION_LIMIT);
}
