/** What happened to the account's funds, in the web wallet's words. */

/** One bell entry, worded. */
export interface NotificationItem {
  id: string
  title: string
  description: string
  /** When it happened, in ms since 1970. */
  ts: number
  severity: "info" | "success" | "error"
  /** front-core's icon name, an SF Symbol's. */
  icon: string
  /** Work still in flight: it cannot be cleared. */
  pending: boolean
  read: boolean
  /** The transaction whose activity row it opens, when it has one. */
  txHash?: string
}

/** The bell's entries, newest first. */
export interface EngineNotifications {
  items: NotificationItem[]
}

export type NotificationsAction =
  /** The list shows, or stops showing. Leaving it marks what it showed read. */
  | { action: "show" | "hide" }
  /** The person opened an entry. */
  | { action: "open"; id: string }
  /** Clears one entry whose work has ended. */
  | { action: "dismiss"; id: string }
  /** Clears every entry whose work has ended. */
  | { action: "clear" }

export interface NotificationRequests {
  notificationsAction: { params: NotificationsAction; result: null }
}
