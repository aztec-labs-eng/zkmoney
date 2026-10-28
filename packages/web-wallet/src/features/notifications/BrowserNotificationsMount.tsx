/**
 * System notifications for new bell entries while the tab is hidden or another window has focus.
 * Local only: no push server, so nothing arrives once the tab is closed or the browser freezes it in
 * the background.
 */

import { useCallback, useEffect, useRef, useState } from "react"
import type { NotificationEntry } from "@obsidion/front-core"
import {
  freshToasts,
  notificationRoute,
  toastKey,
  useNotificationList,
  useRouteOpener,
} from "../../ui/NotificationsPanel"
import { notificationText } from "../../ui/notificationText"
import {
  OPEN_MESSAGE,
  browserNotificationsOn,
  notificationWorker,
  refreshPermission,
  showBrowserNotification,
} from "./browserNotifications"

/** Shows each entry the bell would toast while the page is out of focus. The backlog stays quiet. */
export function BrowserNotificationsMount(): null {
  const { entries, hydrated, opened } = useNotificationList()
  const opener = useRouteOpener()
  const latest = useRef({ entries, opened, opener })
  latest.current = { entries, opened, opener }
  const seen = useRef<Set<string> | null>(null)
  const [since] = useState(Date.now)

  const open = useCallback((entry: NotificationEntry) => {
    latest.current.opened(entry)
    latest.current.opener(entry)?.()
  }, [])

  useEffect(() => {
    if (!hydrated) return
    const fresh = seen.current ? freshToasts(entries, seen.current, since) : []
    seen.current = new Set(entries.map(toastKey))
    if (!fresh.length || !browserNotificationsOn()) return
    // The focused page shows its own toast.
    if (document.visibilityState === "visible" && document.hasFocus()) return
    for (const entry of fresh) {
      void showBrowserNotification(
        entry,
        notificationText(entry),
        notificationRoute(entry)?.to ?? "/",
        () => open(entry),
      )
    }
  }, [entries, hydrated, open, since])

  useEffect(() => {
    // Site settings can change the permission while the tab is away.
    document.addEventListener("visibilitychange", refreshPermission)
    const worker = "serviceWorker" in navigator ? navigator.serviceWorker : undefined
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type !== OPEN_MESSAGE) return
      const entry = latest.current.entries.find((x) => x.id === e.data.entry)
      if (entry) open(entry)
    }
    worker?.addEventListener("message", onMessage)
    worker?.startMessages()
    // Installed up front, so the first notification from a hidden tab waits on nothing.
    if (browserNotificationsOn()) void notificationWorker()
    return () => {
      document.removeEventListener("visibilitychange", refreshPermission)
      worker?.removeEventListener("message", onMessage)
    }
  }, [open])
  return null
}
