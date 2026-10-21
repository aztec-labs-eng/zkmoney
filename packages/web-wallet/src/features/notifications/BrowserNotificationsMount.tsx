/**
 * System notifications for new bell entries while the page is hidden or another window has focus.
 * Local only: with no push server, nothing arrives once the tab is closed or the browser freezes it.
 */

import { useCallback, useEffect, useRef } from "react"
import type { AppNotificationEntry } from "@obsidion/front-core"
import {
  freshToasts,
  notificationRoute,
  toastKey,
  useNotificationList,
  useRouteOpener,
} from "../../ui/NotificationsPanel"
import {
  OPEN_MESSAGE,
  browserNotificationsOn,
  notificationWorker,
  refreshBrowserNotifications,
  showBrowserNotification,
} from "./browserNotifications"

/** Producers whose settled entries report something that happened or needs the person. */
const EVENT_PRODUCERS: ReadonlySet<string> = new Set([
  "bridge",
  "transferReceive",
  "paylinkClaimed",
  "paylinkMigration",
  "reorg",
  "registration",
  "contactAdded",
  "operation",
])

/**
 * Whether an entry is worth a system notification. Live rows report progress, and the old-version
 * funds row restates what the migration dialog shows; an upgrade waiting on the person is news.
 * The person's own actions notify only when they fail.
 */
export function notifiesSystem(entry: AppNotificationEntry): boolean {
  if (entry.pending) return false
  if (entry.producer === "migration") return entry.target.type === "migration.run"
  if (entry.producer === "operation") return entry.severity === "error"
  return EVENT_PRODUCERS.has(entry.producer)
}

/** Shows each event the bell would toast while the page is out of focus. The stored backlog stays quiet. */
export function BrowserNotificationsMount(): null {
  const { entries, hydrated, opened } = useNotificationList()
  const opener = useRouteOpener()
  const latest = useRef({ entries, opened, opener })
  latest.current = { entries, opened, opener }
  const seen = useRef<Set<string> | null>(null)

  const open = useCallback((entry: AppNotificationEntry) => {
    latest.current.opened(entry)
    latest.current.opener(entry)?.()
  }, [])

  useEffect(() => {
    if (!hydrated) return
    const fresh = seen.current ? freshToasts(entries, seen.current).filter(notifiesSystem) : []
    seen.current = new Set(entries.map(toastKey))
    if (!fresh.length || !browserNotificationsOn()) return
    // The focused page shows its own toast.
    if (document.visibilityState === "visible" && document.hasFocus()) return
    for (const entry of fresh) {
      void showBrowserNotification(entry, notificationRoute(entry)?.to ?? "/", () => open(entry))
    }
  }, [entries, hydrated, open])

  useEffect(() => {
    document.addEventListener("visibilitychange", refreshBrowserNotifications)
    const worker = "serviceWorker" in navigator ? navigator.serviceWorker : undefined
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type !== OPEN_MESSAGE) return
      const entry = latest.current.entries.find((x) => x.id === e.data.entry)
      if (entry) open(entry)
    }
    worker?.addEventListener("message", onMessage)
    worker?.startMessages()
    // Registered up front, so the first notification from a hidden tab waits on nothing.
    if (browserNotificationsOn()) void notificationWorker()
    return () => {
      document.removeEventListener("visibilitychange", refreshBrowserNotifications)
      worker?.removeEventListener("message", onMessage)
    }
  }, [open])
  return null
}
