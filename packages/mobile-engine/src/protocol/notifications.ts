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

/**
 * An open request one of the account's contacts sent it over XMTP, or their reminder of it. The web's
 * bell lists neither, so the app words them.
 */
export interface RequestNotice {
  /** The entry's own id: the request's, or for a reminder, the request's and the reminder's time. */
  id: string
  /** The request's id, which its bubble in the sender's chat carries. */
  requestId: string
  /** The sender sent the request again, as a reminder, at `ts`. */
  reminder?: true
  /** Who sent it, without the @. */
  tag: string
  /** What it asks for, in dollars and cents: "$25.00". */
  amount: string
  note?: string
  /** When its sender sent it, or the reminder, in ms since 1970. */
  ts: number
  read: boolean
}

/** The bell's entries, newest first. */
export interface EngineNotifications {
  items: NotificationItem[]
  /**
   * The open requests the account's contacts sent it and their latest reminders, newest first, which
   * the bell lists beside its entries until each is answered or cleared. A request from someone
   * outside the contact book stays under Contacts, as on the web.
   */
  requests: RequestNotice[]
}

export type NotificationsAction =
  /** The list shows, or stops showing. Leaving it marks what it showed read, requests included. */
  | { action: "show" | "hide" }
  /** The person opened an entry. */
  | { action: "open"; id: string }
  /** Clears one entry whose work has ended. */
  | { action: "dismiss"; id: string }
  /** Clears every entry whose work has ended, and every request. */
  | { action: "clear" }
  /** The person opened the request `id`, which marks it and its reminder read. */
  | { action: "openRequest"; id: string }
  /** Clears a request or reminder from the list by its own id. It stays open in its sender's chat. */
  | { action: "dismissRequest"; id: string }

export interface NotificationRequests {
  notificationsAction: { params: NotificationsAction; result: null }
}
