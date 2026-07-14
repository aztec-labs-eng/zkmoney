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

export type RequestIgnoreReason = "no-matching-request"

export type RequestDeferReason = "store-write-failure"
