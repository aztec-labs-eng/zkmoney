/**
 * Types for the payment-request receiver. Pure ports — mounts inject store / binding / verification adapters.
 */

import type { AztecPaymentRequestContent } from "@obsidion/sdk"

/** Store writes the receiver needs. */
export interface RequestStoreWrites {
  /** Insert incoming row; `inserted: false` = duplicate `requestId`. */
  addIncomingRequest(input: IncomingRequestInput): Promise<{ inserted: boolean }>
  /** Terminal status flip; `applied: false` = missing row or monotonic reject. */
  applyStatus(
    requestId: string,
    status: RequestTerminalStatus,
    txHash?: string,
  ): Promise<{ applied: boolean }>
  /** Row lookup for binding / verification. Required when those ports are wired. */
  findById?(requestId: string): Promise<StoredRequestView | null>
  /** Remember an unverified fulfilment tx for the reconciler; does not change status. */
  recordFulfillmentClaim?(requestId: string, txHash: string): Promise<void>
}

/** Row fields the receiver reads for bind / verify. */
export interface StoredRequestView {
  contactTag: string
  direction: "outgoing" | "incoming"
  /** Display amount when atomic fields are absent. */
  amount?: number
  amountAtomic?: string
  tokenDecimals?: number
  tokenAddress?: string
}

/**
 * Registry XMTP binding for a tag (fresh manifest, not contact cache).
 * `null` if unresolved; throw on transport failure → receiver defers.
 */
export interface RequestTagBindingResolver {
  resolveXmtpBinding(tag: string): Promise<string | null>
}

export type RequestTerminalStatus = "fulfilled" | "declined" | "accepted"

/** Fields for an incoming request row. */
export interface IncomingRequestInput {
  requestId: string
  /** Requester's Aztec tag (payee / contact key). */
  requesterTag: string
  /** Raw amount in base units; `"0"` = any amount. */
  amountAtomic: string
  decimals: number
  tokenAddress: string
  tokenSymbol?: string
  networkId: string
  note?: string
  /** Paylink URL the request points at (e.g. a shared-pot link). */
  link?: string
  /** Marks the request as a shared-pot invitation rather than a bill. */
  invite?: string
  expiresAt?: number
}

/** One decoded `AztecPaymentRequestContent` message. */
export interface RequestReceiveInput {
  content: AztecPaymentRequestContent
  /** DM peer XMTP address, or null if unresolvable. Used by the binding check. */
  senderXmtpAddress?: string | null
}

/**
 * Receiver result — never thrown.
 * Driver advances on accepted | duplicate | ignored; holds only on deferred.
 */
export type RequestReceiveStatus =
  | { status: "accepted"; kind: AztecPaymentRequestContent["kind"] }
  | { status: "duplicate" }
  | { status: "ignored"; reason: RequestIgnoreReason }
  | { status: "deferred"; reason: RequestDeferReason }

export type RequestIgnoreReason =
  | "no-matching-request"
  /** Peer ≠ Registry XMTP binding for the claimed tag. */
  | "sender-binding-mismatch"
  /** Fulfilled flip on a non-outgoing row. */
  | "not-outgoing"
  /** Verified tx token/amount does not satisfy the request. */
  | "fulfillment-mismatch"

export type RequestDeferReason =
  | "store-write-failure"
  /** Binding resolver threw (transport); retryable. */
  | "binding-resolver-unavailable"
