import type {
  EngineContacts,
  EngineNotifications,
  NotificationItem,
  RequestNotice,
} from "@obsidion/mobile-engine/protocol"
import { fmt } from "@obsidion/wallet-features/fmt"
import copy from "@obsidion/wallet-features/notifications/notifications.copy"
import { useEffect } from "react"
import { StyleSheet, View } from "react-native"
import { NotificationRow, Pill, ScreenHeader, space, Text, TextButton } from "@obsidion/mobile-ds"
import {
  listed,
  notificationMark,
  REMINDER_MARK,
  REQUEST_MARK,
  requestWords,
  unreadCount,
} from "../../logic/notifications/notifications"
import { rowTime } from "../../logic/time/time"
import { copy as own } from "./NotificationsScreen.copy"

/**
 * The bell's page: the account's notifications and the open requests its contacts sent it, newest
 * first. A request opens its sheet, where it is paid or declined.
 */
export function NotificationsScreen({
  notifications,
  contacts,
  onShown,
  opener,
  onRequest,
  onDismiss,
  onDismissRequest,
  onClear,
  onBack,
}: {
  notifications?: EngineNotifications
  /** Names a request's sender as the person saved them. */
  contacts?: EngineContacts
  onShown(shown: boolean): void
  /** What a tap on the entry does, when it opens anything. */
  opener(item: NotificationItem): (() => void) | undefined
  onRequest(notice: RequestNotice): void
  onDismiss(item: NotificationItem): void
  onDismissRequest(notice: RequestNotice): void
  onClear(): void
  onBack(): void
}) {
  useEffect(() => {
    onShown(true)
    return () => onShown(false)
  }, [onShown])
  const rows = listed(notifications)
  const unread = unreadCount(notifications)
  const now = Date.now()
  return (
    <>
      <ScreenHeader title={copy.panel.title} backLabel={own.back} onBack={onBack}>
        {unread > 0 && <Pill label={fmt(copy.panel.new, { count: unread })} tone="brand" />}
        {rows.some((row) => row.kind === "request" || !row.item.pending) && (
          <TextButton label={copy.panel.clearAll} onPress={onClear} />
        )}
      </ScreenHeader>
      {!notifications ? null : rows.length === 0 ? (
        <Text variant="caption" tone="secondary" align="center">
          {copy.panel.empty}
        </Text>
      ) : (
        <View style={styles.list}>
          {rows.map((row) => {
            if (row.kind === "request") {
              const { notice } = row
              return (
                <NotificationRow
                  key={`request:${notice.id}`}
                  {...requestWords(notice, contacts)}
                  timestamp={rowTime(notice.ts, now)}
                  mark={notice.reminder ? REMINDER_MARK : REQUEST_MARK}
                  unread={notice.read ? undefined : copy.panel.unread}
                  onPress={() => onRequest(notice)}
                  dismiss={{ label: copy.panel.dismiss, action: () => onDismissRequest(notice) }}
                />
              )
            }
            const { item } = row
            return (
              <NotificationRow
                key={item.id}
                title={item.title}
                description={item.description}
                timestamp={rowTime(item.ts, now)}
                mark={notificationMark(item)}
                unread={item.read ? undefined : copy.panel.unread}
                onPress={opener(item)}
                dismiss={
                  item.pending
                    ? undefined
                    : { label: copy.panel.dismiss, action: () => onDismiss(item) }
                }
              />
            )
          })}
        </View>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  list: { gap: space[8] },
})
