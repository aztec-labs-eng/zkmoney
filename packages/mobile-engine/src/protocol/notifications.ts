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
  /** Where it opens: the Activity row the web's bell opens, a chat, a split's page or Account protection. */
  opens?: NotificationOpens
}

/**
 * Where an entry opens: an Activity row, found as the web's bell finds it, a person's chat, a
 * split's page, or Account protection. Hashes match in any case.
 */
export type NotificationOpens =
  /** The row whose transaction it is: a transfer, a paylink, or a withdrawal's or Savings move's burn. */
  | { tx: string }
  /**
   * A deposit's row, by its address and, for a later payment to it, `:` and the payment's index, in
   * any case. The address's own row stands in for a payment it no longer lists apart.
   */
  | { deposit: string }
  /**
   * A withdrawal's row by its id, or a Savings move's by its burn's id, else the row whose
   * transaction is its burn.
   */
  | { withdrawal: string; tx?: string }
  /** A request link's row by the request's id: its own, or the receive that paid it. */
  | { request: string }
  /** The chat with whoever holds this @tag, and the account that a request to them reached. */
  | { chat: string; address?: string }
  /** A split's page, by its index. */
  | { split: number }
  /** Account protection, where a key's add shows its row, in place of the web's Passkeys sheet. */
  | { protection: true }

/** An open request one of the account's contacts sent it, in the app's words. */
export interface RequestNotice {
  /** The request's id, which its bubble in the sender's chat carries. */
  id: string
  /** Who sent it, without the @. */
  tag: string
  /** What it asks for, in dollars and cents: "$25.00". */
  amount: string
  note?: string
  /** When its sender sent it, in ms since 1970. */
  ts: number
  read: boolean
}

/** The bell's entries, newest first. */
export interface EngineNotifications {
  items: NotificationItem[]
  /**
   * The open requests the account's contacts sent it, newest first, which the bell lists beside its
   * entries until each is answered or cleared. A request from someone
   * outside the contact book stays under Contacts, as on the web.
   */
  requests: RequestNotice[]
}

export type NotificationsAction =
  /** The list shows, or stops showing. Leaving it marks what it showed read, requests included. */
  | { action: "show" | "hide" }
  /**
   * The person opened an entry's row: a payment's result or a live entry turns read, and any other
   * ended entry clears.
   */
  | { action: "open"; id: string }
  /** The person tapped an entry that opens no row: it turns read, and stays listed while recent. */
  | { action: "read"; id: string }
  /** Clears one entry whose work has ended. */
  | { action: "dismiss"; id: string }
  /** Clears every entry whose work has ended, and every request. */
  | { action: "clear" }
  /** The person opened the request `id`, which marks it read. */
  | { action: "openRequest"; id: string }
  /** Clears a request from the list by its id. It stays open in its sender's chat. */
  | { action: "dismissRequest"; id: string }

export interface NotificationRequests {
  notificationsAction: { params: NotificationsAction; result: null }
}
