/**
 * Pure logic for the contact payment-request flow (U12): outgoing-row construction, best-effort
 * XMTP announce, and the decline transition. Mirrors mobile's `usePaymentRequests.addOutgoing`,
 * `RequestDeliveryAdapter`, and `useDeclineRequest`; deps are injected so vitest covers it without
 * a client. Delivery never blocks or invalidates the local row — the store is authoritative.
 */
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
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
    asset: WALLET_TOKEN_SYMBOL,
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

export interface FulfillDeps {
  store: Pick<RequestStorage, "findById" | "applyStatus">
  /** Null when no leader XMTP client exists — the local flip still applies. */
  broadcaster: Pick<RequestBroadcaster, "signalFulfilled"> | null
  resolveXmtpAddress(tag: string): Promise<string | null>
  networkId: string
}

/**
 * The shared transition both terminal flips ride: the store's monotonic guard applies the status
 * (a fulfilled or already-declined row never regresses), then the peer is signalled best-effort
 * over XMTP. Returns whether the local flip applied.
 */
async function applyStatusAndSignal(
  id: string,
  deps: Pick<DeclineDeps, "store" | "resolveXmtpAddress" | "networkId">,
  status: "declined" | "fulfilled",
  txHash: string | undefined,
  signal: ((to: { recipientXmtpAddress: string; networkId: string }) => Promise<unknown>) | null,
): Promise<boolean> {
  const target = await deps.store.findById(id)
  const { applied } = await deps.store.applyStatus(id, status, txHash)
  if (!applied) return false
  if (!signal || !target?.contactTag) return true
  try {
    const xmtpAddress = await deps.resolveXmtpAddress(target.contactTag)
    if (!xmtpAddress) return true
    await signal({
      recipientXmtpAddress: xmtpAddress,
      networkId: target.networkId ?? deps.networkId,
    })
  } catch (err) {
    console.warn(`[requestFlow] ${status} signal failed`, err)
  }
  return true
}

/** Decline an incoming request; the requester's row flips via the XMTP signal. */
export async function declineIncomingRequest(id: string, deps: DeclineDeps): Promise<boolean> {
  const b = deps.broadcaster
  return applyStatusAndSignal(
    id,
    deps,
    "declined",
    undefined,
    b && ((to) => b.signalDeclined({ ...to, requestId: id })),
  )
}

/**
 * Payer side of a send that fulfills a request: flip pending → fulfilled with the tx hash, then
 * signal the requester so their outgoing row flips too. Mirrors mobile's post-send fulfillment;
 * the on-chain transfer stays the requester's fallback source of truth.
 */
export async function fulfillRequest(
  id: string,
  txHash: string,
  deps: FulfillDeps,
): Promise<boolean> {
  const b = deps.broadcaster
  return applyStatusAndSignal(
    id,
    deps,
    "fulfilled",
    txHash,
    b && ((to) => b.signalFulfilled({ ...to, requestId: id, fulfillmentTxHash: txHash })),
  )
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
