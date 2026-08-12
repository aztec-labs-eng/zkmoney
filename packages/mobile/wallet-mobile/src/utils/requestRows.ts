/**
 * Native-DTO decoration over front-core's shared payment-request feed projection
 * (`buildRequestRows` — admission, labels, amounts), plus the share-URL re-mint for outgoing link
 * requests (every field the fragment needs is persisted on the row, so no URL is stored).
 */

import { buildRequestRows } from "@obsidion/front-core"

import type { NativeHomeTransactionDTO } from "../../modules/native-ui"
import { avatarColorsForTag } from "./avatarColors"
import type { PaymentRequest } from "./requestStorage"

const ACTIONS: Record<string, NativeHomeTransactionDTO["actions"]> = {
  incoming: [
    { id: "decline", title: "Decline", style: "neutral" },
    { id: "send", title: "Send", style: "gradient" },
  ],
  outgoingContact: [
    { id: "cancel", title: "Cancel", style: "neutral" },
    { id: "remind", title: "Remind", style: "gradient" },
  ],
  outgoingLink: [
    { id: "cancel", title: "Cancel", style: "neutral" },
    { id: "share", title: "Share", style: "gradient", icon: "share" },
  ],
}

export function transformPaymentRequests(
  requests: PaymentRequest[],
  opts: { now: number },
): NativeHomeTransactionDTO[] {
  return buildRequestRows(requests, opts.now).map(
    (row): NativeHomeTransactionDTO => ({
      id: row.id,
      timestampMs: row.timestampMs,
      pending: true,
      counterparty: row.counterparty,
      amountFormatted: row.amount,
      kind: row.kind === "incoming" ? "incomingRequest" : "outgoingRequest",
      phaseLabel: row.statusLabel,
      avatar: row.contactTag
        ? { type: "contact", name: row.contactTag, colorHex: avatarColorsForTag(row.contactTag) }
        : { type: "linkGlyph" },
      actions: ACTIONS[row.kind],
    }),
  )
}

/** "Today, 14:32" for same-day, otherwise "27 Feb, 18:00" — the request-sheet Date row. */
export function formatRequestDateLabel(ms: number, now: number): string {
  const d = new Date(ms)
  const n = new Date(now)
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
  const sameDay =
    d.getFullYear() === n.getFullYear() &&
    d.getMonth() === n.getMonth() &&
    d.getDate() === n.getDate()
  if (sameDay) return `Today, ${time}`
  const month = d.toLocaleString("en-US", { month: "short" })
  return `${d.getDate()} ${month}, ${time}`
}
