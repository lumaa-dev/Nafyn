// The notifications inbox on the web (GET /api/v1/notifications): the unread count the sidebar shows, the
// "mark as read when opened" preference, and how one notification reads and where it leads.
import { useAuthToken } from "~/composables/useAuthToken";

/** one notification, as GET /api/v1/notifications returns it (server/core/inbox.ts) */
export interface InboxNotification {
  id: string,
  kind: string,
  title: string,
  body: string,
  titleKey: string | null,
  bodyKey: string | null,
  args: string[],
  imageUrl: string | null,
  link: { type: "album" | "track" | "requests", id?: string } | null,
  sender: { id: string, username: string, displayName: string | null } | null,
  createdAt: number,
  read: boolean,
  readAt: number | null
}

const AUTO_READ_KEY = "nafyn.notifications.autoRead";
const POLL_MS = 60_000;

let polling = false;

export function useNotifications() {
  const { token } = useAuthToken();
  const unread = useState<number>("notifications-unread", () => 0);
  // per browser: whether opening the notifications page marks what it shows as read (on unless turned off)
  const autoRead = useState<boolean>("notifications-auto-read", () => true);

  async function refreshUnread(): Promise<void> {
    if (!token.value) return;
    try {
      const result = await $fetch<{ unread: number }>("/api/v1/notifications/unread", { headers: { Authorization: token.value } });
      unread.value = result.unread;
    } catch {
      // background traffic: a failed badge refresh says nothing to anyone, the next tick tries again
    }
  }

  /** keeps the unread count fresh: every minute, and when the tab comes back. Once per app. */
  function startPolling(): void {
    if (!import.meta.client || polling) return;
    polling = true;
    autoRead.value = localStorage.getItem(AUTO_READ_KEY) !== "false";
    void refreshUnread();
    setInterval(() => { if (document.visibilityState === "visible") void refreshUnread(); }, POLL_MS);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void refreshUnread(); });
  }

  function setAutoRead(value: boolean): void {
    autoRead.value = value;
    if (import.meta.client) localStorage.setItem(AUTO_READ_KEY, String(value));
  }

  /** marks notifications read / unread; returns the new unread count. Throws (the caller toasts). */
  async function mark(input: { ids?: string[], all?: boolean, upTo?: number }, read: boolean): Promise<number> {
    const result = await $fetch<{ changed: number, unread: number }>("/api/v1/notifications/read", {
      method: "POST",
      headers: { Authorization: token.value ?? "" },
      body: { ...input, read }
    });
    unread.value = result.unread;
    return result.unread;
  }

  return { unread, autoRead, refreshUnread, startPolling, setAutoRead, mark };
}

/** where a notification leads (album / track page, the requests list), or null when nowhere */
export function notificationHref(n: Pick<InboxNotification, "link" | "kind">): string | null {
  // a featured track carries no link (older apps decode link types strictly): it leads to Discover
  if (n.kind === "featured") return "/discover";
  if (!n.link) return null;
  if (n.link.type === "requests") return "/requests";
  if (!n.link.id) return null;
  return n.link.type === "album" ? `/a/${n.link.id}` : `/t/${n.link.id}`;
}
