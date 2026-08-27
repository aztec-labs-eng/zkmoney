/**
 * Pure assembly for the free-form text layer of the contact chat: maps the leader client's
 * plain-text DM history onto renderable bubbles and interleaves them with the payment rows.
 * UI-free so vitest covers it without DOM.
 */
import { formatDateLabel, formatTimeLabel, type ChatMessage } from "@obsidion/front-core"
import type { XmtpTextMessage } from "../../platform/xmtp/xmtpLifecycle"

export interface TextChatMessage {
  kind: "text"
  id: string
  timestamp: number
  direction: "incoming" | "outgoing"
  text: string
  dateLabel: string
  timeLabel: string
}

/** One rendered chat row: a payment bubble or a text bubble. */
export type ContactChatItem = { kind: "payment"; message: ChatMessage } | TextChatMessage

export function textChatMessageOf(row: XmtpTextMessage): TextChatMessage {
  return {
    kind: "text",
    id: row.id,
    timestamp: row.sentAtMs,
    direction: row.direction,
    text: row.text,
    dateLabel: formatDateLabel(row.sentAtMs),
    timeLabel: formatTimeLabel(row.sentAtMs),
  }
}

/** Interleave payment and text rows chronologically. Both inputs arrive pre-sorted. */
export function mergeContactChat(
  payments: ChatMessage[],
  texts: TextChatMessage[],
): ContactChatItem[] {
  const items: ContactChatItem[] = [
    ...payments.map((message) => ({ kind: "payment" as const, message })),
    ...texts,
  ]
  return items.sort((a, b) => timestampOf(a) - timestampOf(b))
}

export function dateLabelOf(item: ContactChatItem): string {
  return item.kind === "text" ? item.dateLabel : item.message.dateLabel
}

function timestampOf(item: ContactChatItem): number {
  return item.kind === "text" ? item.timestamp : item.message.timestamp ?? 0
}
