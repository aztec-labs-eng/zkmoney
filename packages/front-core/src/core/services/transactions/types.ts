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
 * Scope note: this module does NOT handle reorg detection, FINALIZED tracking,
 * outgoing-side records, or notification side-effects. It is intentionally
 * receiver-side-only.
 */

import type {
  OffchainTransferEnvelope,
  TransferEventClaimsEnvelope,
} from "../../../xmtp/receiverTypes"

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

export type PendingHintDiscardReason = "dropped" | "expired" | "claim_invalid" | "hint_cap_exceeded"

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

  /** XMTP envelope as received; carries the sender's `blockNumber` hint. */
  hintPayload: OffchainTransferEnvelope
  /** Verifier claims resolved at receive time (sender L2 addr, amount, etc.). */
  claims: TransferEventClaimsEnvelope

  /** Sender tag for display + per-sender cap accounting. */
  senderTag: string
  xmtpMessageId?: string
  memo?: string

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
  hintPayload: OffchainTransferEnvelope
  claims: TransferEventClaimsEnvelope
  senderTag: string
  xmtpMessageId?: string
  memo?: string
  tokenSymbol?: string
  tokenDecimals?: number
  receivedAt: number
}

/**
 * Discriminated result of `upsertHint`. On `capExceeded`, no record is
 * created (or modified); the caller is responsible for surfacing the
 * rejection via the receiver pipeline (`hint-cap-exceeded`).
 */
export type UpsertHintResult =
  | { inserted: boolean; record: PendingReceiveHintRecord }
  | { capExceeded: "per_sender" | "total" }
