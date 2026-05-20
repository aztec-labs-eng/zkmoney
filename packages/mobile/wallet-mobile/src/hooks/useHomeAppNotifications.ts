import { useCallback, useEffect, useMemo, useState } from "react"

import type { NativeTxDetailDTO } from "../../modules/native-ui"
import type {
  DepositRecord,
  Transaction,
  WithdrawalRecord,
} from "@obsidion/front-core"
import { asyncStorageAdapter } from "../platform"
import {
  AppNotificationStore,
  resolveNotificationTarget,
  toNativeNotificationDTO,
  type AppNotificationEntry,
  type ResolvedNotificationTarget,
} from "../platform/notifications"

function isResolvedTxDetail(
  target: ResolvedNotificationTarget,
): target is { type: "txDetail"; detail: NativeTxDetailDTO } {
  return target.type === "txDetail" && "detail" in target
}

export interface UseHomeAppNotificationsOptions {
  visibleDeposits: DepositRecord[]
  withdrawals: WithdrawalRecord[]
  /**
   * Active account's Transaction list (full union). The transfer.txDetail
   * resolver filters down to TokenTransaction with action: "receive"
   * internally. Empty array is fine; transfer-receive notifications just
   * won't resolve until transactions are passed in.
   */
  transactions?: Transaction[]
  openNotificationsOverlay: () => void
  openTxDetail: (detail: NativeTxDetailDTO) => void
}

export function useHomeAppNotifications({
  visibleDeposits,
  withdrawals,
  transactions,
  openNotificationsOverlay,
  openTxDetail,
}: UseHomeAppNotificationsOptions) {
  const notificationStore = AppNotificationStore.get(asyncStorageAdapter)

  const [appNotifications, setAppNotifications] = useState<AppNotificationEntry[]>(() =>
    notificationStore.list(),
  )

  useEffect(() => {
    let cancelled = false
    void notificationStore.load().then(() => {
      if (!cancelled) setAppNotifications(notificationStore.list())
    })
    const unsubscribe = notificationStore.onListChanged((entries) => {
      if (!cancelled) setAppNotifications(entries)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [notificationStore])

  const notificationsJson = useMemo(
    () => JSON.stringify(appNotifications.map(toNativeNotificationDTO)),
    [appNotifications],
  )

  const hasUnreadNotifications = useMemo(
    () => appNotifications.some((notification) => !notification.read),
    [appNotifications],
  )

  const handleNotificationTap = useCallback(() => {
    openNotificationsOverlay()
  }, [openNotificationsOverlay])

  const handleNotificationRowTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      const id = event.nativeEvent.id
      void (async () => {
        const notification =
          notificationStore.get(id) ?? appNotifications.find((entry) => entry.id === id) ?? null
        const marked = await notificationStore.markRead(id)
        const entry = notification ?? marked
        if (!entry) {
          console.warn("[Home] Notification tap missing entry:", id)
          return
        }

        const resolved = resolveNotificationTarget(entry, {
          deposits: visibleDeposits,
          withdrawals,
          transactions,
        })
        if (!resolved) {
          console.warn("[Home] Notification target could not be resolved:", {
            id,
            target: entry.target,
          })
          return
        }
        if (!isResolvedTxDetail(resolved)) {
          console.warn("[Home] Notification target resolved to unsupported action:", {
            id,
            target: entry.target,
            resolved,
          })
          return
        }

        openTxDetail(resolved.detail)
      })().catch((err) => {
        console.warn("[Home] Notification tap failed:", err)
      })
    },
    [appNotifications, notificationStore, openTxDetail, visibleDeposits, withdrawals, transactions],
  )

  const handleMarkAsRead = useCallback(() => {
    void notificationStore.markAllRead().catch((err) => {
      console.warn("[Home] Mark as read failed:", err)
    })
  }, [notificationStore])

  return {
    notificationsJson,
    hasUnreadNotifications,
    handleNotificationTap,
    handleNotificationRowTap,
    handleMarkAsRead,
  }
}
