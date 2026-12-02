import type { EngineNotifications, NotificationItem } from "@obsidion/mobile-engine/protocol"
import type { IconName, NotificationRowProps } from "@obsidion/mobile-ds"

/** front-core's icon names, SF Symbols, as the app's glyphs draw them, as the web's panel maps them. */
const GLYPHS: Readonly<Record<string, IconName>> = {
  "arrow.down.left": "arrow-down-left",
  "arrow.up.right": "arrow-up-right",
  "link": "link",
  "checkmark.circle": "check",
  "checkmark.circle.fill": "check",
  "exclamationmark.triangle": "alert",
  "exclamationmark.triangle.fill": "alert",
  "xmark.circle.fill": "x-bold",
  "arrow.uturn.backward": "reply",
  "person.crop.circle.badge.plus": "user-follow",
  "clock.arrow.circlepath": "history-clock",
  "key": "key",
}

/** An entry's disc: a spinner while its work runs, else its glyph, on the bad tone for a failure. */
export function notificationMark(item: NotificationItem): NotificationRowProps["mark"] {
  if (item.pending) return "pending"
  return { icon: GLYPHS[item.icon] ?? "bell", tone: item.severity === "error" ? "bad" : "brand" }
}

/** How many entries the person has not seen. */
export const unreadCount = (notifications: EngineNotifications | undefined) =>
  notifications?.items.filter((item) => !item.read).length ?? 0
