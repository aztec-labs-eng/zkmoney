/**
 * Native-DTO decoration over front-core's shared payment-request feed projection
 * (`buildRequestRows` — admission, labels, amounts), plus the share-URL re-mint for outgoing link
 * requests (every field the fragment needs is persisted on the row, so no URL is stored).
 */

import { buildRequestRows, encodeRequestInline } from "@obsidion/front-core"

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

/**
 * Rebuild the shareable link for a stored outgoing `kind:"link"` row. Prefers
 * the mint-time `requesterTag` so a re-share reproduces the original link even
 * after a tag rename; `requesterTag` param is the fallback for older rows.
 * Returns null for rows the v3 encoder can't represent (legacy `req-…` ids, no
 * tokenAddress) — the Share action no-ops.
 */
export function buildRequestShareUrl(request: PaymentRequest, requesterTag: string): string | null {
  if (!request.networkId || !request.tokenAddress) return null
  try {
    const fragment = encodeRequestInline({
      requestId: request.id,
      requesterTag: request.requesterTag || requesterTag,
      ...(request.requesterAddress !== undefined && { requesterAddress: request.requesterAddress }),
      amountAtomic: BigInt(request.amountAtomic ?? "0"),
      tokenAddress: request.tokenAddress,
      tokenSymbol: request.asset,
      // Omit when the stored row has no decimals: a legacy (pre-v2) row's
      // amountAtomic is 6-dp, and the decoder falls back to 6 dp only while the
      // field stays absent. Never force-stamp 18 here.
      ...(request.tokenDecimals !== undefined && { tokenDecimals: request.tokenDecimals }),
      ...(request.note !== undefined && { note: request.note }),
      ...(request.expiresAt !== undefined && { expiresAt: request.expiresAt }),
      networkId: request.networkId,
    })
    return `https://paylink.zk.money/request#${fragment}`
  } catch {
    return null
  }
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
