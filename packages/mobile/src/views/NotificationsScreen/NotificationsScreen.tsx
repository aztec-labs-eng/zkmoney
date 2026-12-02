import type { EngineNotifications, NotificationItem } from "@obsidion/mobile-engine/protocol"
import { fmt } from "@obsidion/wallet-features/fmt"
import copy from "@obsidion/wallet-features/notifications/notifications.copy"
import { useEffect } from "react"
import { StyleSheet, View } from "react-native"
import { NotificationRow, Pill, ScreenHeader, space, Text, TextButton } from "@obsidion/mobile-ds"
import { notificationMark, unreadCount } from "../../logic/notifications/notifications"
import { rowTime } from "../../logic/time/time"
import { copy as own } from "./NotificationsScreen.copy"

/** The bell's page: the account's notifications, newest first. */
export function NotificationsScreen({
  notifications,
  onShown,
  opener,
  onDismiss,
  onClear,
  onBack,
}: {
  notifications?: EngineNotifications
  onShown(shown: boolean): void
  /** What a tap on the entry does, when it opens anything. */
  opener(item: NotificationItem): (() => void) | undefined
  onDismiss(item: NotificationItem): void
  onClear(): void
  onBack(): void
}) {
  useEffect(() => {
    onShown(true)
    return () => onShown(false)
  }, [onShown])
  const items = notifications?.items ?? []
  const unread = unreadCount(notifications)
  const now = Date.now()
  return (
    <>
      <ScreenHeader title={copy.panel.title} backLabel={own.back} onBack={onBack}>
        {unread > 0 && <Pill label={fmt(copy.panel.new, { count: unread })} tone="brand" />}
        {items.some((item) => !item.pending) && (
          <TextButton label={copy.panel.clearAll} onPress={onClear} />
        )}
      </ScreenHeader>
      {!notifications ? null : items.length === 0 ? (
        <Text variant="caption" tone="secondary" align="center">
          {copy.panel.empty}
        </Text>
      ) : (
        <View style={styles.list}>
          {items.map((item) => (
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
          ))}
        </View>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  list: { gap: space[8] },
})
