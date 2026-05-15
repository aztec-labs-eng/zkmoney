/**
 * OutgoingBroadcastQueue — durable retry queue for outgoing XMTP transfer
 * broadcasts.
 *
 * The mobile send path calls `broadcastSendResult` immediately after a tx is
 * accepted into the mempool. That early broadcast is best-effort and can fail
 * for transient reasons (XMTP network outage, codec serialization, recipient
 * client offline). This queue persists every outgoing broadcast so the next
 * app foreground can drain pending entries until the broadcast succeeds or
 * the underlying tx is dropped.
 *
 * Design:
 *   - Pure front-core, free of `@aztec/*` runtime imports. The broadcaster
 *     is injected as a structural `{ broadcast(input): Promise<BroadcastStatus> }`.
 *   - Backed by `RecordStorage<OutgoingBroadcastRecord>` for the persistence
 *     kernel; mirrors `PendingReceiveHintStore` API conventions.
 *   - Dropped-tx awareness via an injected
 *     `isTerminalForTxHash(txHash)` callback. The queue does NOT subscribe to
 *     `TxLifecycleService` directly — the callback approach keeps front-core
 *     decoupled from the lifecycle singleton and avoids long-lived listeners
 *     for a feature whose only consumer is the foreground-resume drain.
 *   - Idempotent on `txHash` per R4a: duplicate `enqueue` for an existing
 *     pending record upserts mutable metadata but never resets `attempts`.
 *     Duplicate `enqueue` against a `sent` / `failed-terminal` record is a
 *     no-op.
 *   - Indefinite retries: failed/skipped broadcast attempts stay `pending`
 *     and preserve attempt/error telemetry. Only a dropped tx gives up.
 */

import { fromTransferEventMessage, toTransferEventMessage } from "@obsidion/sdk"

import type { IStorageAdapter } from "../../storages/adapter"
import type { BroadcastInput, BroadcastStatus } from "../../../xmtp/types"
import { RecordStorage } from "../bridge/RecordStorage"
import { PendingCoordinationLoop } from "../coordination/PendingCoordinationLoop"
import type { AttemptOutcome } from "../coordination/types"
import {
  PENDING_BROADCAST_TTL_MS,
  type OutgoingBroadcastDrainResult,
  type OutgoingBroadcastEnqueueContext,
  type OutgoingBroadcastEnqueueResult,
  type OutgoingBroadcastFailReason,
  type OutgoingBroadcastRecord,
  type PersistedBroadcastInput,
  type PersistedOutgoingBroadcastRecord,
} from "./types"

export const OUTGOING_BROADCAST_QUEUE_STORAGE_KEY = "@obsidion/outgoing-broadcasts/queue"

const STORE_LABEL = "OutgoingBroadcastQueue"

/**
 * Wall-clock cap on a single `broadcaster.broadcast()` call. Long enough to
 * survive XMTP relay latency under load; short enough that a hung send
 * doesn't park the drain forever.
 */
const BROADCAST_TIMEOUT_MS = 30_000

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}

/**
 * Race `promise` against a timeout. On timeout the returned promise rejects
 * with an `Error` carrying `tag` as its message; the underlying call is
 * abandoned (its later resolution / rejection is unobserved).
 */
function withTimeout<T>(promise: Promise<T>, ms: number, tag: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const handle = setTimeout(() => reject(new Error(tag)), ms)
    promise.then(
      (value) => {
        clearTimeout(handle)
        resolve(value)
      },
      (err) => {
        clearTimeout(handle)
        reject(err)
      },
    )
  })
}

/** Composite key for the per-(network, account, txHash) scope. */
export function makeBroadcastKey(
  networkId: string,
  accountAddress: string,
  txHash: string,
): string {
  return `${networkId}::${accountAddress.toLowerCase()}::${normalizeBroadcastTxHash(txHash)}`
}

export function normalizeBroadcastTxHash(txHash: string): string {
  return txHash.toLowerCase()
}

/** Inverse of the txHash component of `makeBroadcastKey`. */
function extractTxHashFromBroadcastKey(key: string): string {
  return key.split("::").pop() ?? ""
}

/**
 * Project the runtime `BroadcastInput` into its JSON-safe persisted form.
 * `Fr` / `AztecAddress` / `TxHash` / `bigint` inside `transferEventMessage`
 * become hex / decimal strings via the sdk codec projection, and
 * `amountAtomic` is forced to a string so `JSON.stringify` never sees a
 * `bigint`.
 */
function projectInput(input: BroadcastInput): PersistedBroadcastInput {
  return {
    recipientXmtpAddress: input.recipientXmtpAddress,
    senderTag: input.senderTag,
    token: input.token,
    amountAtomic:
      typeof input.amountAtomic === "bigint" ? input.amountAtomic.toString() : input.amountAtomic,
    networkId: input.networkId,
    memo: input.memo,
    transferEventMessage: input.transferEventMessage
      ? fromTransferEventMessage(input.transferEventMessage)
      : undefined,
  }
}

/** Inverse of `projectInput` — rebuilds runtime types for the broadcaster. */
function hydrateInput(persisted: PersistedBroadcastInput): BroadcastInput {
  return {
    recipientXmtpAddress: persisted.recipientXmtpAddress,
    senderTag: persisted.senderTag,
    token: persisted.token,
    amountAtomic: persisted.amountAtomic,
    networkId: persisted.networkId,
    memo: persisted.memo,
    transferEventMessage: persisted.transferEventMessage
      ? toTransferEventMessage(persisted.transferEventMessage)
      : undefined,
  }
}

function projectRecord(record: OutgoingBroadcastRecord): PersistedOutgoingBroadcastRecord {
  return { ...record, input: projectInput(record.input) }
}

function hydrateRecord(persisted: PersistedOutgoingBroadcastRecord): OutgoingBroadcastRecord {
  return { ...persisted, input: hydrateInput(persisted.input) }
}

/** Structural broadcaster interface — matches `TransferBroadcaster` but is decoupled. */
export interface OutgoingBroadcaster {
  broadcast(input: BroadcastInput): Promise<BroadcastStatus>
}

export interface OutgoingBroadcastQueueOptions {
  storage: IStorageAdapter
  broadcaster: OutgoingBroadcaster
  /**
   * Optional dropped-tx oracle. Called during `drain` for each pending
   * record; if it resolves to `true`, the record is marked `failed-terminal`
   * with `failReason: "tx-dropped"` and no broadcast attempt is made.
   *
   * Production wires this to `TxLifecycleService` via a thin adapter (see
   * Unit 6). Tests stub it directly.
   */
  isTerminalForTxHash?: (txHash: string) => Promise<boolean>
  /** Optional override for tests; defaults to the production key. */
  storageKey?: string
  /** Optional override for tests; default = `PENDING_BROADCAST_TTL_MS`. */
  ttlMs?: number
  /** Optional clock override for tests; defaults to `Date.now`. */
  now?: () => number
}

export class OutgoingBroadcastQueue {
  private records: RecordStorage<PersistedOutgoingBroadcastRecord>
  private broadcaster: OutgoingBroadcaster
  private isTerminalForTxHash?: (txHash: string) => Promise<boolean>
  private ttlMs: number
  private now: () => number
  // Indefinite retries — no TTL, no retry cap. Only terminal triggers are
  // `isTerminalForKey` (tx-dropped) and broadcaster `skipped`.
  private loop: PendingCoordinationLoop<
    OutgoingBroadcastRecord,
    OutgoingBroadcastFailReason,
    BroadcastInput
  >

  constructor(options: OutgoingBroadcastQueueOptions) {
    this.broadcaster = options.broadcaster
    this.isTerminalForTxHash = options.isTerminalForTxHash
    this.ttlMs = options.ttlMs ?? PENDING_BROADCAST_TTL_MS
    this.now = options.now ?? Date.now
    this.records = new RecordStorage<PersistedOutgoingBroadcastRecord>({
      storage: options.storage,
      storageKey: options.storageKey ?? OUTGOING_BROADCAST_QUEUE_STORAGE_KEY,
      keyOf: (r) => makeBroadcastKey(r.networkId, r.accountAddress, r.txHash),
      label: STORE_LABEL,
    })

    this.loop = new PendingCoordinationLoop<
      OutgoingBroadcastRecord,
      OutgoingBroadcastFailReason,
      BroadcastInput
    >({
      attempt: (input) => this.attemptBroadcast(input),
      operations: {
        projectInput: (record) => record.input,
        // No TTL — `expiresAt` on records is informational only.
        isExpired: () => false,
        attemptsOf: (record) => record.attempts,
        getKey: (record) =>
          makeBroadcastKey(record.networkId, record.accountAddress, record.txHash),
        markDone: this.markDone,
        markGaveUp: this.markGaveUp,
        markRetryError: this.markRetryError,
        markRetryCheckBack: this.markRetryCheckBack,
      },
      reasons: { terminal: "tx-dropped" },
      isTerminalForKey: this.isTerminalForTxHash
        ? (key) => this.isTerminalForTxHash!(extractTxHashFromBroadcastKey(key))
        : undefined,
      now: this.now,
      label: STORE_LABEL,
    })
  }

  // Adapter methods for the loop's `OperationsAdapter`. Arrow form binds
  // `this` automatically.

  private markDone = async (record: OutgoingBroadcastRecord): Promise<void> => {
    await this.markSent(record.txHash, record.accountAddress, record.networkId)
  }

  private markGaveUp = async (
    record: OutgoingBroadcastRecord,
    reason: OutgoingBroadcastFailReason,
  ): Promise<void> => {
    await this.markFailedTerminal(
      record.txHash,
      record.accountAddress,
      record.networkId,
      reason,
    )
  }

  // Bumps attempts + stamps lastAttemptAt/lastError. No cap — record stays
  // pending until `sent` or the dropped-tx oracle fires.
  private markRetryError = async (
    record: OutgoingBroadcastRecord,
    error: string | undefined,
  ): Promise<void> => {
    await this.applyPatchUnchecked(record.txHash, record.accountAddress, record.networkId, {
      attempts: record.attempts + 1,
      lastAttemptAt: this.now(),
      lastError: error,
      failReason: undefined,
    })
  }

  // Unreachable — `attemptBroadcast` never returns retry-check-back.
  // Warn instead of throw so a regression doesn't blow up the drain.
  private markRetryCheckBack = async (
    record: OutgoingBroadcastRecord,
  ): Promise<void> => {
    console.warn(
      `[${STORE_LABEL}] markRetryCheckBack called unexpectedly for ` +
        `${makeBroadcastKey(record.networkId, record.accountAddress, record.txHash)} ` +
        `— this loop never returns retry-check-back outcomes.`,
    )
  }

  /**
   * Translate `BroadcastStatus` to `AttemptOutcome`. `sent` → done; `skipped`
   * and `failed` both → retry-error (only a dropped tx is terminal here, via
   * `isTerminalForKey`).
   */
  private async attemptBroadcast(
    input: BroadcastInput,
  ): Promise<AttemptOutcome<OutgoingBroadcastFailReason>> {
    // Wall-clock cap so a hung XMTP send (native TCP stall, relay unreachable
    // without RST) can't park the drain forever. The retry-error outcome
    // leaves the record pending; the next drain re-attempts.
    let status: BroadcastStatus
    try {
      status = await withTimeout(
        this.broadcaster.broadcast(input),
        BROADCAST_TIMEOUT_MS,
        "broadcast-timeout",
      )
    } catch (err) {
      return { kind: "retry-error", error: getErrorMessage(err) }
    }
    if (status.status === "sent") {
      return { kind: "done" }
    }
    if (status.status === "skipped") {
      return { kind: "retry-error", error: `skipped:${status.reason}` }
    }
    return { kind: "retry-error", error: status.reason }
  }

  /**
   * Convenience factory matching the `static create` shape used elsewhere in
   * the codebase. Loads the underlying `RecordStorage` before returning so
   * callers don't need to await `load()` explicitly.
   */
  static async create(options: OutgoingBroadcastQueueOptions): Promise<OutgoingBroadcastQueue> {
    const queue = new OutgoingBroadcastQueue(options)
    await queue.load()
    return queue
  }

  async load(): Promise<void> {
    await this.records.load()
  }

  // ==========================================================================
  // Writes
  // ==========================================================================

  /**
   * Enqueue a new outgoing broadcast. Idempotent on `txHash` within a
   * `(account, network)` scope:
   *   - First call inserts a fresh pending record with `attempts=0`.
   *   - Subsequent calls against a still-pending record upsert mutable input
   *     metadata (memo, token, etc.) but preserve `attempts` and timestamps.
   *   - Calls against a `sent` or `failed-terminal` record are a no-op
   *     (`inserted: false, noOp: true`).
   */
  async enqueue(
    input: BroadcastInput,
    ctx: OutgoingBroadcastEnqueueContext,
  ): Promise<OutgoingBroadcastEnqueueResult> {
    await this.records.load()
    const key = makeBroadcastKey(ctx.networkId, ctx.accountAddress, ctx.txHash)
    const existing = this.records.getByKey(key)

    if (existing) {
      if (existing.status !== "pending") {
        return { inserted: false, record: hydrateRecord(existing), noOp: true }
      }
      const merged: PersistedOutgoingBroadcastRecord = {
        ...existing,
        input: projectInput(input),
      }
      await this.records.setRecord(key, merged)
      return { inserted: false, record: hydrateRecord(merged) }
    }

    const createdAt = this.now()
    const record: PersistedOutgoingBroadcastRecord = {
      txHash: normalizeBroadcastTxHash(ctx.txHash),
      accountAddress: ctx.accountAddress,
      networkId: ctx.networkId,
      input: projectInput(input),
      attempts: 0,
      createdAt,
      expiresAt: createdAt + this.ttlMs,
      status: "pending",
    }
    await this.records.setRecord(key, record)
    return { inserted: true, record: hydrateRecord(record) }
  }

  /**
   * Apply a partial patch to an existing record. Returns `null` if no record
   * exists at the composite key. Lifecycle-transition fields (`status`,
   * `failReason`) are not patchable through this public surface — use
   * `markSent` / `markFailedTerminal` so transitions stay observable.
   */
  async applyPatch(
    txHash: string,
    accountAddress: string,
    networkId: string,
    patch: Omit<Partial<OutgoingBroadcastRecord>, "status" | "failReason">,
  ): Promise<OutgoingBroadcastRecord | null> {
    return this.applyPatchUnchecked(txHash, accountAddress, networkId, patch)
  }

  private async applyPatchUnchecked(
    txHash: string,
    accountAddress: string,
    networkId: string,
    patch: Partial<OutgoingBroadcastRecord>,
  ): Promise<OutgoingBroadcastRecord | null> {
    await this.records.load()
    const key = makeBroadcastKey(networkId, accountAddress, txHash)
    const existing = this.records.getByKey(key)
    if (!existing) return null
    // `patch.input` (if provided) is a runtime `BroadcastInput` — project it
    // before merging into the persisted record. All other patch fields are
    // primitives shared between the two record shapes.
    const { input: patchInput, ...rest } = patch
    const merged: PersistedOutgoingBroadcastRecord = {
      ...existing,
      ...rest,
      ...(patchInput !== undefined ? { input: projectInput(patchInput) } : {}),
    }
    await this.records.setRecord(key, merged)
    return hydrateRecord(merged)
  }

  /** Flip `status → sent`. Idempotent. */
  async markSent(
    txHash: string,
    accountAddress: string,
    networkId: string,
  ): Promise<OutgoingBroadcastRecord | null> {
    return this.applyPatchUnchecked(txHash, accountAddress, networkId, {
      status: "sent",
      lastAttemptAt: this.now(),
      lastError: undefined,
      failReason: undefined,
    })
  }

  /** Flip `status → failed-terminal` with a reason. Idempotent (last reason wins). */
  async markFailedTerminal(
    txHash: string,
    accountAddress: string,
    networkId: string,
    reason: OutgoingBroadcastFailReason,
  ): Promise<OutgoingBroadcastRecord | null> {
    return this.applyPatchUnchecked(txHash, accountAddress, networkId, {
      status: "failed-terminal",
      failReason: reason,
      lastAttemptAt: this.now(),
    })
  }

  /** Remove every record for `(accountAddress, networkId)` — used on sign-out / network switch. */
  async clearForAccount(accountAddress: string, networkId: string): Promise<void> {
    await this.records.load()
    const lower = accountAddress.toLowerCase()
    const toDelete = this.records
      .list()
      .filter((r) => r.accountAddress.toLowerCase() === lower && r.networkId === networkId)
    for (const record of toDelete) {
      await this.records.removeByKey(
        makeBroadcastKey(record.networkId, record.accountAddress, record.txHash),
      )
    }
  }

  // ==========================================================================
  // Reads
  // ==========================================================================

  /** `status === 'pending'` records for the given scope. */
  listPending(accountAddress: string, networkId: string): OutgoingBroadcastRecord[] {
    const lower = accountAddress.toLowerCase()
    return this.records
      .list()
      .filter(
        (r) =>
          r.accountAddress.toLowerCase() === lower &&
          r.networkId === networkId &&
          r.status === "pending",
      )
      .map(hydrateRecord)
  }

  /** Read a single record by composite key. */
  getRecord(
    txHash: string,
    accountAddress: string,
    networkId: string,
  ): OutgoingBroadcastRecord | null {
    const persisted = this.records.getByKey(makeBroadcastKey(networkId, accountAddress, txHash))
    return persisted ? hydrateRecord(persisted) : null
  }

  /** All persisted records (any status) — primarily for tests / debugging. */
  listAll(): OutgoingBroadcastRecord[] {
    return this.records.list().map(hydrateRecord)
  }

  // ==========================================================================
  // Drain
  // ==========================================================================

  /**
   * Snapshot pending records for `(accountAddress, networkId)`, run the
   * coordination loop, and translate its counts into the queue's
   * `OutgoingBroadcastDrainResult` shape. Terminal only on tx-dropped
   * (oracle); failed/skipped attempts retry indefinitely.
   */
  async drain(accountAddress: string, networkId: string): Promise<OutgoingBroadcastDrainResult> {
    const pending = this.listPending(accountAddress, networkId)
    const counts = await this.loop.processBatch(pending)
    return {
      sent: counts.done,
      retried: counts.retried,
      givenUp: counts.gaveUp,
    }
  }

  // ==========================================================================
  // Subscriptions
  // ==========================================================================

  onUpdated(listener: (record: OutgoingBroadcastRecord) => void): () => void {
    return this.records.onUpdated((persisted) => listener(hydrateRecord(persisted)))
  }

  onListChanged(listener: (records: OutgoingBroadcastRecord[]) => void): () => void {
    return this.records.onListChanged((persisted) => listener(persisted.map(hydrateRecord)))
  }
}
