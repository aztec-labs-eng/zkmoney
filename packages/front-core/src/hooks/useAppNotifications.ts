import { useCallback } from "react"
import { AppNotificationStore } from "../core/services/notifications"
import { useCachedRecords } from "./useCachedRecords"

/** Live view of the in-app notification store singleton (must already be initialized). */
export function useAppNotifications() {
  const store = AppNotificationStore.get()
  const { records, hydrated } = useCachedRecords(store)
  const entries = records.filter((e) => !e.dismissedAt)
  const markRead = useCallback((id: string) => store.markRead(id).catch(console.warn), [store])
  const markAllRead = useCallback(() => store.markAllRead().catch(console.warn), [store])
  const dismiss = useCallback((id: string) => store.dismiss(id).catch(console.warn), [store])
  const dismissAll = useCallback(() => store.dismissAll().catch(console.warn), [store])
  return {
    entries,
    hydrated,
    unreadCount: entries.filter((e) => !e.read).length,
    markRead,
    markAllRead,
    dismiss,
    dismissAll,
  }
}
