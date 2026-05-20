/**
 * Types for the outgoing-broadcast queue (Unit 4 of the XMTP early-broadcast
 * plan). Kept separate from the queue class so consumers can import the record
 * shape without dragging in `RecordStorage` / `IStorageAdapter`.
 *
 * Free of `@aztec/*` runtime imports by design: `BroadcastInput` is a
 * structurally typed payload defined in `packages/front-core/src/xmtp/types.ts`.
 */

import type { EncodedOffchainEvent } from "@obsidion/sdk"

import type { BroadcastInput } from "../../../xmtp/types"

/**
 * Wallclock age marker retained on records for telemetry/debug cleanup. Drain
 * does not abandon a queued broadcast solely because this timestamp elapsed.
 */
export const PENDING_BROADCAST_TTL_MS = 24 * 60 * 60 * 1000

/** Lifecycle status of a queued broadcast. */
export type OutgoingBroadcastStatus =
  /** Ready to attempt or retry. */
  | "pending"
  /** Broadcast succeeded on a prior attempt. */
  | "sent"
  /** Gave up because the underlying tx was dropped. */
  | "failed-terminal"

/** Reason a queue entry transitioned to `failed-terminal`. */
export type OutgoingBroadcastFailReason =
  /** `TxLifecycleService` (or equivalent oracle) reported the tx as terminal-failed (DROPPED). */
  | "tx-dropped"
  /** Legacy/manual reason: wallclock TTL elapsed before the broadcast could succeed. */
  | "expired"
  /** Legacy/manual reason: failed attempts exhausted an older bounded-retry policy. */
  | "attempts-exhausted"
  /**
   * Legacy/manual reason: broadcaster returned `status: "skipped"` under an
   * older policy where skipped broadcasts were terminalized.
   */
  | "skipped-permanent"

/**
 * Persisted record for a single outgoing broadcast attempt. One per `txHash`
 * per `(account, network)` scope.
 */
export interface OutgoingBroadcastRecord {
  /** Dedup key. Lower-cased on insert. */
  txHash: string
  /** Owning account (mixed case preserved; comparisons are case-insensitive). */
  accountAddress: string
  /** Network scoping — same string namespace as `BroadcastInput.networkId`. */
  networkId: string
  /** Payload to replay to `broadcaster.broadcast(input)`. */
  input: BroadcastInput
  /** Count of failed/skipped broadcast attempts that remained pending. */
  attempts: number
  /** Epoch ms when the record was first inserted. */
  createdAt: number
  /** `createdAt + PENDING_BROADCAST_TTL_MS`; informational, not a drain cutoff. */
  expiresAt: number
  /** Epoch ms of the last broadcast attempt (success or fail). */
  lastAttemptAt?: number
  /** Serialized error/skip reason from the last non-sent attempt. */
  lastError?: string
  /** Current lifecycle status. */
  status: OutgoingBroadcastStatus
  /** Set when `status === "failed-terminal"`. */
  failReason?: OutgoingBroadcastFailReason
}

/**
 * JSON-safe projection of `BroadcastInput` used as the on-disk shape.
 *
 * The queue's public API takes/returns runtime `BroadcastInput` values; this
 * type is the internal storage form. `transferEventMessage` is the
 * sdk-defined codec projection (hex strings for Fr / AztecAddress / TxHash,
 * decimal string for bigint), and `amountAtomic` is normalized to a string
 * so the persisted record never contains a `bigint` that `JSON.stringify`
 * would choke on.
 */
export interface PersistedBroadcastInput {
  recipientXmtpAddress: BroadcastInput["recipientXmtpAddress"]
  senderTag: BroadcastInput["senderTag"]
  token: BroadcastInput["token"]
  amountAtomic: string
  networkId: BroadcastInput["networkId"]
  memo?: BroadcastInput["memo"]
  transferEventMessage?: EncodedOffchainEvent
}

/**
 * Persisted record shape. Mirrors `OutgoingBroadcastRecord` but swaps the
 * runtime `input: BroadcastInput` for the JSON-safe `PersistedBroadcastInput`.
 */
export interface PersistedOutgoingBroadcastRecord
  extends Omit<OutgoingBroadcastRecord, "input"> {
  input: PersistedBroadcastInput
}

/** Context passed alongside the `BroadcastInput` to disambiguate scope. */
export interface OutgoingBroadcastEnqueueContext {
  txHash: string
  accountAddress: string
  networkId: string
}

/** Return of `enqueue` — distinguishes a fresh insert from an idempotent re-enqueue. */
export interface OutgoingBroadcastEnqueueResult {
  /** `true` when a new record was inserted; `false` on any upsert/no-op. */
  inserted: boolean
  /** Current record. May be `null` when the upsert was a no-op against a terminal record. */
  record: OutgoingBroadcastRecord | null
  /** Set when the call was a no-op against a `sent` / `failed-terminal` record. */
  noOp?: boolean
}

/** Aggregate result of one `drain` invocation. Used by callers for telemetry. */
export interface OutgoingBroadcastDrainResult {
  /** Records that flipped `pending → sent` during this drain. */
  sent: number
  /** Records that were attempted and stayed `pending` (retryable failure/skip). */
  retried: number
  /** Records that flipped `pending → failed-terminal` during this drain. */
  givenUp: number
}
