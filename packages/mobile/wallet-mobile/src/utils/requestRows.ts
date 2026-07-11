/**
 * Payment-request → feed-row projection shared by the Home pending tab and the
 * Activity list, plus the share-URL re-mint for outgoing link requests (every
 * field the fragment needs is persisted on the row, so no URL is stored).
 */

import { encodeRequestInline } from "@obsidion/front-core"

import type { NativeHomeTransactionDTO } from "../../modules/native-ui"
import { avatarColorsForTag } from "./avatarColors"
import type { PaymentRequest } from "./requestStorage"

function isExpired(request: PaymentRequest, now: number): boolean {
  return request.expiresAt != null && now > request.expiresAt
}

function usd(amount: number, sign: "+" | "-"): string {
  return `${sign}$${amount.toFixed(2)}`
}

export function transformPaymentRequests(
  requests: PaymentRequest[],
  opts: { now: number },
): NativeHomeTransactionDTO[] {
  return requests
    .filter((r) => r.status === "pending" && !isExpired(r, opts.now))
    .map((r): NativeHomeTransactionDTO => {
      const base = { id: r.id, timestampMs: r.createdAt, pending: true }
      if (r.direction === "incoming") {
        return {
          ...base,
          counterparty: `@${r.contactTag}`,
          amountFormatted: usd(r.amount, "-"),
          kind: "incomingRequest",
          phaseLabel: "You owe",
          avatar: { type: "contact", name: r.contactTag, colorHex: avatarColorsForTag(r.contactTag) },
          actions: [
            { id: "decline", title: "Decline", style: "neutral" },
            { id: "send", title: "Send", style: "gradient" },
          ],
        }
      }
      if (r.kind === "link") {
        return {
          ...base,
          counterparty: "Requested via link",
          amountFormatted: r.amount > 0 ? usd(r.amount, "+") : "Any amount",
          kind: "outgoingRequest",
          phaseLabel: "Pending",
          avatar: { type: "linkGlyph" },
          actions: [
            { id: "cancel", title: "Cancel", style: "neutral" },
            { id: "share", title: "Share", style: "gradient", icon: "share" },
          ],
        }
      }
      return {
        ...base,
        counterparty: `@${r.contactTag}`,
        amountFormatted: usd(r.amount, "+"),
        kind: "outgoingRequest",
        phaseLabel: "Owes you",
        avatar: { type: "contact", name: r.contactTag, colorHex: avatarColorsForTag(r.contactTag) },
        actions: [
          { id: "cancel", title: "Cancel", style: "neutral" },
          { id: "remind", title: "Remind", style: "gradient" },
        ],
      }
    })
}

/** Rebuild the shareable link for a stored outgoing `kind:"link"` row. */
export function buildRequestShareUrl(request: PaymentRequest, requesterTag: string): string | null {
  if (!request.networkId) return null
  const fragment = encodeRequestInline({
    requestId: request.id,
    requesterTag,
    amountAtomic: BigInt(request.amountAtomic ?? "0"),
    tokenSymbol: request.asset,
    // Omit when the stored row has no decimals: a legacy (pre-v2) row's
    // amountAtomic is 6-dp, and the decoder's `?? 6` fallback only recovers the
    // right amount while the field stays absent. Never force-stamp 18 here.
    ...(request.tokenDecimals !== undefined && { tokenDecimals: request.tokenDecimals }),
    ...(request.note !== undefined && { note: request.note }),
    ...(request.expiresAt !== undefined && { expiresAt: request.expiresAt }),
    networkId: request.networkId,
  })
  return `https://paylink.zk.money/request#${fragment}`
}

/** "Today, 14:32" for same-day, otherwise "27 Feb, 18:00" — the request-sheet Date row. */
export function formatRequestDateLabel(ms: number, now: number): string {
  const d = new Date(ms)
  const n = new Date(now)
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
  const sameDay =
    d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()
  if (sameDay) return `Today, ${time}`
  const month = d.toLocaleString("en-US", { month: "short" })
  return `${d.getDate()} ${month}, ${time}`
}
