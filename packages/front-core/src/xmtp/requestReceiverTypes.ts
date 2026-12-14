/**
 * Types for the payment-request receiver. Pure ports — mounts inject store / binding / verification adapters.
 */

import type { AztecPaymentRequestContent } from "@obsidion/sdk"

/** Store writes the receiver needs. */
export interface RequestStoreWrites {
  /**
   * Insert incoming row; `inserted: false` = duplicate `requestId`, or with `overBudget` a request
   * too old for the stored-request budgets to keep.
   */
  addIncomingRequest(input: IncomingRequestInput): Promise<{ inserted: boolean; overBudget?: true }>
  /** The payer turned the request down; `applied: false` = missing row or not pending. */
  decline(requestId: string): Promise<{ applied: boolean }>
  /**
   * The requester withdrew the request; `applied: false` = missing row, not one the account was
   * asked, or not pending.
   */
  cancel(requestId: string): Promise<{ applied: boolean }>
  /**
   * `requesterTag` sent its request again at `at`, as a reminder. `applied: false` = no pending
   * request of theirs, or none sent before `at`.
   */
  remind(requestId: string, requesterTag: string, at: number): Promise<{ applied: boolean }>
  /**
   * An outgoing request's payer said they paid with pay method `method`, which marks a plain
   * request paid and leaves a split share to its requester; `applied: false` = missing row, not a
   * pending outgoing request the feed lists, or already claimed. `sentAt` dates the claim.
   */
  claimPaidAnotherWay(
    requestId: string,
    method: number,
    sentAt: number | undefined,
  ): Promise<{ applied: boolean }>
  /** A split share's payer was shown `sipaAddress`; `applied: false` = nothing changed. */
  setDepositAddress(requestId: string, sipaAddress: string): Promise<{ applied: boolean }>
  /** Row lookup for the binding gate. Required when a binding resolver is wired. */
  findById?(requestId: string): Promise<StoredRequestView | null>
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
 * A tag's Registry bootstrap address (fresh manifest, not contact cache).
 * `null` if unresolved; throw on transport failure → receiver defers.
 */
export interface RequestTagBindingResolver {
  resolveXmtpBinding(tag: string): Promise<string | null>
}

/** Who may send new requests. A throw admits: the UI filters by sender again. */
export interface RequestSenderPolicy {
  admitsRequester(tag: string): Promise<boolean>
}

/** Fields for an incoming request row. */
export interface IncomingRequestInput {
  requestId: string
  /** Requester's Aztec tag (payee / contact key), normalized. */
  requesterTag: string
  /** Raw amount in base units; `"0"` = any amount. */
  amountAtomic: string
  decimals: number
  tokenAddress: string
  tokenSymbol?: string
  networkId: string
  note?: string
  expiresAt?: number
  /** The payer's share of a split bill. */
  splitShare?: boolean
  /** When the requester sent the message (ms), from the XMTP envelope. */
  sentAt?: number
}

/** One decoded `AztecPaymentRequestContent` message. */
export interface RequestReceiveInput {
  content: AztecPaymentRequestContent
  /** Every address on the DM peer's inbox; empty if unresolvable. Used by the tag check. */
  senderXmtpAddresses?: readonly string[]
  /** The message's XMTP send time (ms). */
  sentAt?: number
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
  /** The claimed tag's bootstrap address is not on the peer's inbox. */
  | "sender-binding-mismatch"
  /** The sender policy refused the requester. */
  | "sender-not-admitted"
  /** The requester tag is not one the wallet can claim or look up. */
  | "invalid-requester-tag"
  /** Older than every request the stored-request budgets keep. */
  | "over-budget"

export type RequestDeferReason =
  | "store-write-failure"
  /** Binding resolver threw (transport); retryable. */
  | "binding-resolver-unavailable"
