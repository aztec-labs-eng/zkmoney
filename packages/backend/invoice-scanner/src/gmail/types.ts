/**
 * Gmail REST v1 wire shapes — only the fields this service reads.
 *
 * Every id-ish field is a string on the wire. `historyId` and `internalDate` are 64-bit values
 * JSON cannot hold, so they stay strings here: they are stored and passed on, never compared as
 * numbers.
 */

/** What `messages.list` returns per message: ids only, no headers and no body. */
export interface GmailMessageRef {
  id: string
  threadId: string
}

export interface GmailListMessagesResponse {
  messages?: GmailMessageRef[]
  nextPageToken?: string
  resultSizeEstimate?: number
}

/** `raw` is populated only for `format=RAW`. */
export interface GmailMessage {
  id: string
  threadId?: string
  labelIds?: string[]
  snippet?: string
  historyId?: string
  internalDate?: string
  sizeEstimate?: number
  raw?: string
}

export type GmailHistoryType = "messageAdded" | "messageDeleted" | "labelAdded" | "labelRemoved"

export interface GmailHistoryMessageEvent {
  message: GmailMessage
}

export interface GmailHistoryLabelEvent {
  message: GmailMessage
  labelIds?: string[]
}

export interface GmailHistoryRecord {
  id: string
  messages?: GmailMessageRef[]
  messagesAdded?: GmailHistoryMessageEvent[]
  messagesDeleted?: GmailHistoryMessageEvent[]
  labelsAdded?: GmailHistoryLabelEvent[]
  labelsRemoved?: GmailHistoryLabelEvent[]
}

/**
 * `historyId` here is the MAILBOX's current id, not the last record's. It advances on an empty
 * page too, which is what lets a quiet mailbox's cursor stay inside Gmail's retention window
 * instead of ageing out into a full re-scan.
 */
export interface GmailHistoryResponse {
  history?: GmailHistoryRecord[]
  nextPageToken?: string
  historyId: string
}

export interface GmailProfile {
  emailAddress: string
  messagesTotal: number
  threadsTotal: number
  historyId: string
}

/** A fetched message with its RFC 2822 bytes. The bytes are what DKIM verification consumes. */
export interface RawMessage {
  id: string
  threadId: string | null
  historyId?: string
  /** Gmail's receipt timestamp, epoch ms as a string. Not the sender's Date header. */
  internalDate?: string
  labelIds: string[]
  sizeEstimate?: number
  raw: Uint8Array
}
