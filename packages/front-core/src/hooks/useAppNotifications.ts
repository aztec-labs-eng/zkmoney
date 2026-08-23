import { useCallback } from "react"
import { AppNotificationStore } from "../core/services/notifications"
import { useCachedRecords } from "./useCachedRecords"

/** Live view of the in-app notification store singleton (must already be initialized). */
export function useAppNotifications() {
  const store = AppNotificationStore.get()
  const { records: entries } = useCachedRecords(store)
  const markRead = useCallback((id: string) => store.markRead(id).catch(console.warn), [store])
  const markAllRead = useCallback(() => store.markAllRead().catch(console.warn), [store])
  return { entries, unreadCount: entries.filter((e) => !e.read).length, markRead, markAllRead }
}
