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
   * Row lookup feeding the sender-binding check on fulfilled/declined flips.
   * Required when a `RequestTagBindingResolver` is wired; without it those
   * flips skip the binding check.
   */
  findById?(requestId: string): Promise<{ contactTag: string } | null>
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
 * - `duplicate` — an incoming request whose `requestId` already exists.
 * - `ignored`   — terminal no-op (fulfilled/declined with no matching pending row).
 * - `deferred`  — a store write threw; the driver holds the cursor and retries.
 *
 * The driver advances its cursor on every terminal status (accepted | duplicate
 * | ignored) and holds only on `deferred`.
 */
export type RequestReceiveStatus =
  | { status: "accepted"; kind: AztecPaymentRequestContent["kind"] }
  | { status: "duplicate" }
  | { status: "ignored"; reason: RequestIgnoreReason }
  | { status: "deferred"; reason: RequestDeferReason }

export type RequestIgnoreReason =
  | "no-matching-request"
  /** The DM peer does not match the Registry's published XMTP binding for the
   *  claimed tag (or the binding / peer is unresolvable). Skipped, never stored. */
  | "sender-binding-mismatch"

export type RequestDeferReason =
  | "store-write-failure"
  /** The binding resolver threw — transport outage. Retryable, never an accept. */
  | "binding-resolver-unavailable"
