/**
 * Types for the receiver-side pending-hint store + poller.
 *
 * Background
 * ----------
 * When the XMTP sender broadcasts a transfer envelope before the tx is mined
 * (early-broadcast feature), the receiver can land a message whose claimed
 * `txHash` is not yet visible on-chain. Instead of dropping the message, the
 * receiver writes a `PendingReceiveHintRecord` and the `PendingReceiveHintPoller`
 * re-runs verification once `node.getTxReceipt(txHash)` resolves with a
 * `blockNumber`. On verifier success → promote to a confirmed incoming row.
 * On DROPPED / 1h TTL / K failed verifier attempts → discard silently.
 *
 * Scope note: on promotion the row is stamped with the mined block anchor and
 * registered with the `ConfirmationTracker`, which owns reorg demotes and
 * FINALIZED tracking from there. Never-promoted hints get no reorg handling —
 * discard is silent. Outgoing-side records and notification side-effects are
 * out of scope. Intentionally receiver-side-only.
 */

import type { TransferEventClaimsEnvelope } from "../../../xmtp/receiverTypes"

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Defensive 1h wallclock TTL bound against hint-flood DoS. */
export const PENDING_HINT_TTL_MS = 60 * 60 * 1000

/** Per-senderTag cap on `status='pending'` records per (account, network). */
export const PENDING_HINT_PER_SENDER_CAP = 50

/** Total cap on `status='pending'` records per (account, network). */
export const PENDING_HINT_TOTAL_CAP = 500

/**
 * Verifier-false retry budget after the receipt is mined. After K consecutive
 * verifier-false results, the hint is discarded as `claim_invalid`.
 */
export const PENDING_HINT_VERIFIER_RETRY_LIMIT = 3

/** Default poll cadence while foregrounded — matches the receiver driver tick. */
export const PENDING_HINT_POLL_INTERVAL_MS = 3_000

// ---------------------------------------------------------------------------
// Record schema
// ---------------------------------------------------------------------------

export type PendingHintStatus = "pending" | "promoted" | "discarded"

export type PendingHintDiscardReason = "dropped" | "expired" | "claim_invalid"

/**
 * A receiver-side record of an XMTP transfer envelope whose tx is (or was) not
 * yet visible on-chain at receive time. Keyed by `txHash` within each
 * `(accountAddress, networkId)` scope.
 */
export interface PendingReceiveHintRecord {
  /** Dedup key within `(accountAddress, networkId)` scope. */
  txHash: string
  accountAddress: string
  networkId: string

  /** Verifier claims resolved at receive time (sender L2 addr, amount, etc.). */
  claims: TransferEventClaimsEnvelope

  /** Sender tag for display + per-sender cap accounting. */
  senderTag: string
  xmtpMessageId?: string
  memo?: string

  /** Token contract address (hex). Sourced from the wire payload's
   *  `content.token`. The poller uses this to resolve display
   *  symbol/decimals when promoting the record to a verified row. */
  tokenAddress: string
  tokenSymbol?: string
  tokenDecimals?: number

  receivedAt: number
  /** `receivedAt + PENDING_HINT_TTL_MS`. */
  expiresAt: number

  status: PendingHintStatus
  /** Verifier-false retry count, capped at `PENDING_HINT_VERIFIER_RETRY_LIMIT`. */
  retryCount: number
  lastCheckedAt?: number
  lastCheckError?: string
  discardReason?: PendingHintDiscardReason
}

/**
 * Input shape for `PendingReceiveHintStore.upsertHint`. The store derives
 * `expiresAt`, `status`, and `retryCount` automatically.
 */
export interface UpsertHintInput {
  txHash: string
  accountAddress: string
  networkId: string
  claims: TransferEventClaimsEnvelope
  senderTag: string
  xmtpMessageId?: string
  memo?: string
  tokenAddress: string
  tokenSymbol?: string
  tokenDecimals?: number
  receivedAt: number
}

/**
 * Result of `upsertHint`. `inserted` is true for genuinely new records and
 * false for merges into an existing `txHash`. `evicted` is set only when
 * the new insertion forced an LRU eviction in some scope; the field is
 * purely informational (for telemetry/logging) — callers don't branch on
 * it. The store always admits the new hint either way.
 */
export interface UpsertHintResult {
  inserted: boolean
  record: PendingReceiveHintRecord
  evicted?: { txHash: string; scope: "per_sender" | "total" }
}

// ---------------------------------------------------------------------------
// Coordination-loop registry
// ---------------------------------------------------------------------------

/**
 * Read-only handle a coordination-loop owner registers with the lifecycle
 * service. `id` is the kebab-case key used in `getCoordinationState`'s
 * result map (e.g. `"outgoing-broadcast"`, `"pending-receive-hint"`).
 * `getRecordByTxHash` returns `null` when the loop has no record for the
 * given hash. Intentionally minimal — keep it read-only.
 */
export interface CoordinationLoopRegistration<TRecord = unknown> {
  id: string
  getRecordByTxHash: (txHash: string) => TRecord | null
}

/** `{ [loopId]: TRecord | null }`; empty when no loops are registered. */
export type CoordinationStateAggregate = Record<string, unknown | null>

