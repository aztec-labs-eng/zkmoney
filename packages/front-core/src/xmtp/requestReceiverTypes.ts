/**
 * Public type surface for the payment-request receiver pipeline.
 *
 * Lives in `@obsidion/front-core` alongside the transfer receiver types. The
 * receiver is pure orchestration over an injected `RequestStoreWrites` port —
 * front-core cannot import the mobile `RequestStorage`, so the mount injects an
 * adapter that satisfies this port. No `@aztec/*` runtime imports here.
 */

import type { AztecPaymentRequestContent } from "@obsidion/sdk"

/**
 * Store-write surface the receiver needs. The mobile adapter wraps
 * `RequestStorage`; a hand-rolled fake satisfies it in tests.
 */
export interface RequestStoreWrites {
  /**
   * Insert an incoming request row. `inserted: false` means a row with this
   * `requestId` already exists (dedup on the join key).
   */
  addIncomingRequest(input: IncomingRequestInput): Promise<{ inserted: boolean }>
  /**
   * Apply a terminal status transition to the matching row. `applied: false`
   * means either there is no row with this `requestId`, or the monotonic guard
   * rejected the transition (e.g. already fulfilled).
   */
  applyStatus(
    requestId: string,
    status: RequestTerminalStatus,
    txHash?: string,
  ): Promise<{ applied: boolean }>
  /**
   * Row lookup feeding the sender-binding check on fulfilled/declined flips
   * and the fulfilment verification. Required when a
   * `RequestTagBindingResolver` or `VerifiedTransferReads` is wired; without
   * it those checks are skipped. Adapters should return the full row view —
   * verification degrades field-by-field when optional fields are absent.
   */
  findById?(requestId: string): Promise<StoredRequestView | null>
  /**
   * Record an unverified fulfilment claim: remember the cited tx hash on a
   * still-pending row so the verified-transfer reconciler can flip it once
   * the on-chain transfer lands. Never changes status. Required (with
   * `findById`) for verification-gated fulfilment; without it a fulfilled
   * signal flips the row on the signal alone (legacy platforms).
   */
  recordFulfillmentClaim?(requestId: string, txHash: string): Promise<void>
}

/** Row fields the receiver reads to bind and verify a fulfil/decline signal. */
export interface StoredRequestView {
  contactTag: string
  direction?: "outgoing" | "incoming"
  /** Display amount (fallback when atomic fields are absent). */
  amount?: number
  amountAtomic?: string
  tokenDecimals?: number
  tokenAddress?: string
}

/**
 * Lookup of an already-verified incoming transfer by tx hash. Adapters wrap
 * `TransactionStorage.findByTxHash` filtered to `action:"receive"` rows —
 * those exist only after the transfer verifier proved the on-chain
 * `TransferEvent`. When wired (with `findById` + `recordFulfillmentClaim`),
 * a `request-fulfilled` signal can only flip a row whose cited tx is
 * verified and satisfies the request; otherwise it just records the claim.
 */
export interface VerifiedTransferReads {
  findVerifiedReceive(txHash: string): Promise<VerifiedReceiveView | null>
}

export interface VerifiedReceiveView {
  tokenAddress: string
  decimals: number
  /** Display amount (raw / 10^decimals) as stored on the verified row. */
  amount: number
}

/**
 * Published XMTP binding lookup for a tag, read through the Registry with a
 * fresh manifest (never a contact cache). `null` when the tag does not resolve
 * or has no verified binding. Throws on transport failure — the receiver maps
 * the throw to a retryable defer, never an accept.
 */
export interface RequestTagBindingResolver {
  resolveXmtpBinding(tag: string): Promise<string | null>
}

export type RequestTerminalStatus = "fulfilled" | "declined"

/** Fields the receiver hands the store to build an incoming request row. */
export interface IncomingRequestInput {
  requestId: string
  /** Requester's normalized Aztec tag — the payee, and the chat-contact key. */
  requesterTag: string
  /** Raw amount in the token's base units. `"0"` = "any amount". */
  amountAtomic: string
  decimals: number
  tokenAddress: string
  tokenSymbol?: string
  networkId: string
  note?: string
  expiresAt?: number
}

/** One decoded `AztecPaymentRequestContent` message. */
export interface RequestReceiveInput {
  content: AztecPaymentRequestContent
  /**
   * Authenticated XMTP address of the DM peer (driver-resolved), or null when
   * unresolvable. Consumed by the sender-binding check; ignored when no
   * `RequestTagBindingResolver` is wired.
   */
  senderXmtpAddress?: string | null
}

/**
 * The receiver's discriminated return type. Never thrown.
 *
 * - `accepted`  — the store applied the message (row inserted or status flipped).
 *   For `request-fulfilled` under verification, `verified: true` means the
 *   cited tx was found verified and the row flipped; `verified: false` means
 *   only a fulfilment claim was recorded (the reconciler flips the row once
 *   the transfer verifies).
 * - `duplicate` — an incoming request whose `requestId` already exists.
 * - `ignored`   — terminal no-op (see `RequestIgnoreReason`).
 * - `deferred`  — a store write threw; the driver holds the cursor and retries.
 *
 * The driver advances its cursor on every terminal status (accepted | duplicate
 * | ignored) and holds only on `deferred`.
 */
export type RequestReceiveStatus =
  | { status: "accepted"; kind: AztecPaymentRequestContent["kind"]; verified?: boolean }
  | { status: "duplicate" }
  | { status: "ignored"; reason: RequestIgnoreReason }
  | { status: "deferred"; reason: RequestDeferReason }

export type RequestIgnoreReason =
  | "no-matching-request"
  /** The DM peer does not match the Registry's published XMTP binding for the
   *  claimed tag (or the binding / peer is unresolvable). Skipped, never stored. */
  | "sender-binding-mismatch"
  /** Fulfilled flip aimed at a row this device does not own (not outgoing). */
  | "not-outgoing"
  /** The cited tx is verified but its token/amount does not satisfy the request. */
  | "fulfillment-mismatch"

export type RequestDeferReason =
  | "store-write-failure"
  /** The binding resolver threw — transport outage. Retryable, never an accept. */
  | "binding-resolver-unavailable"
