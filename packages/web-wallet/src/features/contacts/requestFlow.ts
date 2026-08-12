/**
 * Pure logic for the contact payment-request flow (U12): outgoing-row construction, best-effort
 * XMTP announce, and the decline transition. Mirrors mobile's `usePaymentRequests.addOutgoing`,
 * `RequestDeliveryAdapter`, and `useDeclineRequest`; deps are injected so vitest covers it without
 * a client. Delivery never blocks or invalidates the local row — the store is authoritative.
 */
import { parseUnits } from "viem"
import type { PaymentRequest, RequestBroadcaster, RequestStorage } from "@obsidion/front-core"

/** Mint a pending outgoing contact-request row, or null when the amount doesn't parse positive. */
export function newOutgoingRequest(
  contactTag: string,
  amountText: string,
  decimals: number,
): PaymentRequest | null {
  const amount = Number.parseFloat(amountText)
  if (!Number.isFinite(amount) || amount <= 0) return null
  let amountAtomic: string
  try {
    // parseUnits over the raw text keeps exact base units (no float round-trip, no 1e-7 notation).
    amountAtomic = parseUnits(amountText.trim(), decimals).toString()
  } catch {
    return null
  }
  return {
    id: `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    contactTag,
    amount,
    asset: "BOLD",
    direction: "outgoing",
    status: "pending",
    createdAt: Date.now(),
    kind: "contact",
    amountAtomic,
    tokenDecimals: decimals,
  }
}

export interface AnnounceDeps {
  broadcaster: Pick<RequestBroadcaster, "announce">
  /** Registry tag → published XMTP address; null when the tag has no binding. */
  resolveXmtpAddress(tag: string): Promise<string | null>
  requesterTag: string
  networkId: string
  token: { address: string; symbol?: string; decimals: number }
}

/** Best-effort announce of a persisted outgoing row. Never throws. */
export async function announceOutgoingRequest(
  request: PaymentRequest,
  deps: AnnounceDeps,
): Promise<void> {
  try {
    const xmtpAddress = await deps.resolveXmtpAddress(request.contactTag)
    if (!xmtpAddress) return
    await deps.broadcaster.announce({
      recipientXmtpAddress: xmtpAddress,
      requestId: request.id,
      requesterTag: deps.requesterTag,
      amountAtomic:
        request.amountAtomic ??
        BigInt(Math.round(request.amount * 10 ** deps.token.decimals)).toString(),
      token: deps.token,
      networkId: deps.networkId,
      note: request.note,
      expiresAt: request.expiresAt,
    })
  } catch (err) {
    console.warn("[requestFlow] announce failed", err)
  }
}

export interface DeclineDeps {
  store: Pick<RequestStorage, "findById" | "applyStatus">
  /** Null when no leader XMTP client exists — the local flip still applies. */
  broadcaster: Pick<RequestBroadcaster, "signalDeclined"> | null
  resolveXmtpAddress(tag: string): Promise<string | null>
  networkId: string
}

/**
 * Decline an incoming request: the store's monotonic guard flips pending → declined (a fulfilled
 * or already-declined row never regresses), then the requester is signalled best-effort over XMTP.
 * Returns whether the local flip applied.
 */
export async function declineIncomingRequest(id: string, deps: DeclineDeps): Promise<boolean> {
  const target = await deps.store.findById(id)
  const { applied } = await deps.store.applyStatus(id, "declined")
  if (!applied) return false
  if (!deps.broadcaster || !target?.contactTag) return true
  try {
    const xmtpAddress = await deps.resolveXmtpAddress(target.contactTag)
    if (!xmtpAddress) return true
    await deps.broadcaster.signalDeclined({
      recipientXmtpAddress: xmtpAddress,
      requestId: id,
      networkId: target.networkId ?? deps.networkId,
    })
  } catch (err) {
    console.warn("[requestFlow] decline signal failed", err)
  }
  return true
}

export interface FulfillDeps {
  store: Pick<RequestStorage, "findById" | "applyStatus">
  /** Null when no leader XMTP client exists — the local flip still applies. */
  broadcaster: Pick<RequestBroadcaster, "signalFulfilled"> | null
  resolveXmtpAddress(tag: string): Promise<string | null>
  networkId: string
}

/**
 * Payer side of a send that fulfills a request: flip pending → fulfilled with the tx hash
 * (monotonic guard — fulfilled always wins), then signal the requester best-effort over XMTP so
 * their outgoing row flips too. Mirrors mobile's post-send fulfillment in usePaymentFlow; the
 * on-chain transfer stays the requester's fallback source of truth.
 */
export async function fulfillRequest(
  id: string,
  txHash: string,
  deps: FulfillDeps,
): Promise<boolean> {
  const target = await deps.store.findById(id)
  const { applied } = await deps.store.applyStatus(id, "fulfilled", txHash)
  if (!applied) return false
  if (!deps.broadcaster || !target?.contactTag) return true
  try {
    const xmtpAddress = await deps.resolveXmtpAddress(target.contactTag)
    if (!xmtpAddress) return true
    await deps.broadcaster.signalFulfilled({
      recipientXmtpAddress: xmtpAddress,
      requestId: id,
      fulfillmentTxHash: txHash,
      networkId: target.networkId ?? deps.networkId,
    })
  } catch (err) {
    console.warn("[requestFlow] fulfilled signal failed", err)
  }
  return true
}

/**
 * Payer side of a send that fulfills a LINK request. Unlike `fulfillRequest`,
 * the payer normally has no local row (the outgoing `kind:"link"` row lives on
 * the requester's device), so the local flip is best-effort and the signal is
 * sent unconditionally with the requester tag from the decoded packet —
 * matching mobile's unconditional post-send signal.
 */
export async function fulfillLinkRequest(
  id: string,
  txHash: string,
  requesterTag: string,
  deps: FulfillDeps,
): Promise<void> {
  await deps.store.applyStatus(id, "fulfilled", txHash).catch(() => {})
  if (!deps.broadcaster || !requesterTag) return
  try {
    const xmtpAddress = await deps.resolveXmtpAddress(requesterTag)
    if (!xmtpAddress) return
    await deps.broadcaster.signalFulfilled({
      recipientXmtpAddress: xmtpAddress,
      requestId: id,
      fulfillmentTxHash: txHash,
      networkId: deps.networkId,
    })
  } catch (err) {
    console.warn("[requestFlow] link fulfilled signal failed", err)
  }
}
