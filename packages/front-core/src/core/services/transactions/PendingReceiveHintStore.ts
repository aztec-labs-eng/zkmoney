/**
 * PendingReceiveHintStore — persistent registry of XMTP transfer envelopes
 * whose tx is (or was) not yet visible on-chain at receive time.
 *
 * Backed by `RecordStorage<PendingReceiveHintRecord>` from
 * `../bridge/RecordStorage.ts`. Keys are scoped per
 * `(networkId, accountAddress, txHash)` so the same hash never collides
 * across networks or accounts on multi-wallet devices.
 *
 * Cap enforcement happens at `upsertHint` time:
 *   - per-senderTag (default 50)
 *   - total per `(account, network)` (default 500)
 * Caps count only `status='pending'` records; promoted/discarded rows do
 * not consume cap budget.
 *
 * When a new insertion would breach a cap, the store evicts the oldest
 * `pending` record in the breached scope (LRU by `receivedAt`) rather than
 * rejecting the new hint. The new hint always lands. The evicted record is
 * hard-deleted (no tombstone). Rationale: pending hints are
 * already-verifier-confirmed real receives; the cap exists to bound
 * storage, not to decide which real receive counts. Under cap pressure the
 * oldest unmined-and-unpromoted hint is the one most likely to be stuck,
 * so eviction by age trades a stale receive for a fresh one.
 *
 * Receiver-side feature only. No reorg state, no outgoing-side records.
 */

import type { IStorageAdapter } from "../../storages/adapter"
import { RecordStorage } from "../bridge/RecordStorage"
import {
  PENDING_HINT_PER_SENDER_CAP,
  PENDING_HINT_TOTAL_CAP,
  PENDING_HINT_TTL_MS,
  type PendingHintDiscardReason,
  type PendingReceiveHintRecord,
  type UpsertHintInput,
  type UpsertHintResult,
} from "./types"

export const PENDING_RECEIVE_HINTS_STORAGE_KEY =
  "@obsidion/pending-receive-hints/records"

const STORE_LABEL = "PendingReceiveHintStore"

/** Composite key for the per-(network, account, txHash) scope. */
export function makeHintKey(
  networkId: string,
  accountAddress: string,
  txHash: string,
): string {
  return `${networkId}::${accountAddress.toLowerCase()}::${normalizeTxHash(txHash)}`
}

export function normalizeTxHash(txHash: string): string {
  return txHash.toLowerCase()
}

export interface PendingReceiveHintStoreOptions {
  storage: IStorageAdapter
  /** Optional override for tests; defaults to the production key. */
  storageKey?: string
  /** Optional override for tests; default = `PENDING_HINT_PER_SENDER_CAP`. */
  perSenderCap?: number
  /** Optional override for tests; default = `PENDING_HINT_TOTAL_CAP`. */
  totalCap?: number
  /** Optional override for tests; default = `PENDING_HINT_TTL_MS`. */
  ttlMs?: number
  /** Optional clock override for tests; defaults to `Date.now`. */
  now?: () => number
}

export class PendingReceiveHintStore {
  private records: RecordStorage<PendingReceiveHintRecord>
  private perSenderCap: number
  private totalCap: number
  private ttlMs: number
  private now: () => number

  constructor(options: PendingReceiveHintStoreOptions) {
    this.now = options.now ?? Date.now
    this.perSenderCap = options.perSenderCap ?? PENDING_HINT_PER_SENDER_CAP
    this.totalCap = options.totalCap ?? PENDING_HINT_TOTAL_CAP
    this.ttlMs = options.ttlMs ?? PENDING_HINT_TTL_MS
    this.records = new RecordStorage<PendingReceiveHintRecord>({
      storage: options.storage,
      storageKey: options.storageKey ?? PENDING_RECEIVE_HINTS_STORAGE_KEY,
      keyOf: (r) => makeHintKey(r.networkId, r.accountAddress, r.txHash),
      label: STORE_LABEL,
    })
  }

  // ==========================================================================
  // Lifecycle
  // ==========================================================================

  async load(): Promise<void> {
    await this.records.load()
  }

  // ==========================================================================
  // Writes
  // ==========================================================================

  /**
   * Insert a new pending hint, or merge metadata into an existing record
   * (idempotent on `txHash`). For a duplicate:
   *   - status is NEVER reset (a promoted/discarded record stays so).
   *   - retryCount is NEVER reset.
   *   - mutable metadata (`xmtpMessageId`, `memo`, `claims`, `hintPayload`,
   *     `senderTag`) is updated to the latest values; the original
   *     `receivedAt` / `expiresAt` are preserved.
   *
   * Cap rejection happens only for genuinely new insertions; merging into
   * an existing record never trips the cap.
   */
  async upsertHint(input: UpsertHintInput): Promise<UpsertHintResult> {
    await this.records.load()
    const key = makeHintKey(input.networkId, input.accountAddress, input.txHash)
    const existing = this.records.getByKey(key)

    if (existing) {
      const merged: PendingReceiveHintRecord = {
        ...existing,
        hintPayload: input.hintPayload,
        claims: input.claims,
        senderTag: input.senderTag,
        xmtpMessageId: input.xmtpMessageId ?? existing.xmtpMessageId,
        memo: input.memo ?? existing.memo,
        tokenSymbol: input.tokenSymbol ?? existing.tokenSymbol,
        tokenDecimals: input.tokenDecimals ?? existing.tokenDecimals,
      }
      await this.records.setRecord(key, merged)
      return { inserted: false, record: merged }
    }

    // New insertion — evict oldest pending in scope if a cap would breach.
    // Check total first; freeing a slot there may also relieve per-sender
    // pressure. Re-query after each eviction so the second check sees the
    // up-to-date pending set.
    let evicted: { txHash: string; scope: "per_sender" | "total" } | undefined

    let pendingForScope = this.listPending(input.accountAddress, input.networkId)
    if (pendingForScope.length >= this.totalCap) {
      const victim = oldestPending(pendingForScope)
      if (victim) {
        await this.records.removeByKey(
          makeHintKey(victim.networkId, victim.accountAddress, victim.txHash),
        )
        evicted = { txHash: victim.txHash, scope: "total" }
        pendingForScope = this.listPending(input.accountAddress, input.networkId)
      }
    }

    const perSenderPending = pendingForScope.filter((r) => r.senderTag === input.senderTag)
    if (perSenderPending.length >= this.perSenderCap) {
      const victim = oldestPending(perSenderPending)
      if (victim) {
        await this.records.removeByKey(
          makeHintKey(victim.networkId, victim.accountAddress, victim.txHash),
        )
        // Per-sender eviction wins over a previously-recorded total eviction
        // in the (rare) double-breach case; this only affects the telemetry
        // field. The new record still lands either way.
        evicted = { txHash: victim.txHash, scope: "per_sender" }
      }
    }

    const record: PendingReceiveHintRecord = {
      txHash: normalizeTxHash(input.txHash),
      accountAddress: input.accountAddress,
      networkId: input.networkId,
      hintPayload: input.hintPayload,
      claims: input.claims,
      senderTag: input.senderTag,
      xmtpMessageId: input.xmtpMessageId,
      memo: input.memo,
      tokenSymbol: input.tokenSymbol,
      tokenDecimals: input.tokenDecimals,
      receivedAt: input.receivedAt,
      expiresAt: input.receivedAt + this.ttlMs,
      status: "pending",
      retryCount: 0,
    }
    await this.records.setRecord(key, record)
    return { inserted: true, record, evicted }
  }

  /**
   * Apply a partial patch to an existing record. No-op (returns null) if the
   * record doesn't exist. Lifecycle-transition fields (`status`, `discardReason`)
   * are not patchable through this public surface — use `markPromoted` /
   * `markDiscarded` so transitions stay observable.
   */
  async applyPatch(
    txHash: string,
    accountAddress: string,
    networkId: string,
    patch: Omit<Partial<PendingReceiveHintRecord>, "status" | "discardReason">,
  ): Promise<PendingReceiveHintRecord | null> {
    return this.applyPatchUnchecked(txHash, accountAddress, networkId, patch)
  }

  private async applyPatchUnchecked(
    txHash: string,
    accountAddress: string,
    networkId: string,
    patch: Partial<PendingReceiveHintRecord>,
  ): Promise<PendingReceiveHintRecord | null> {
    await this.records.load()
    const key = makeHintKey(networkId, accountAddress, txHash)
    const existing = this.records.getByKey(key)
    if (!existing) return null
    const merged: PendingReceiveHintRecord = { ...existing, ...patch }
    await this.records.setRecord(key, merged)
    return merged
  }

  async markPromoted(
    txHash: string,
    accountAddress: string,
    networkId: string,
  ): Promise<PendingReceiveHintRecord | null> {
    return this.applyPatchUnchecked(txHash, accountAddress, networkId, {
      status: "promoted",
      lastCheckedAt: this.now(),
    })
  }

  async markDiscarded(
    txHash: string,
    accountAddress: string,
    networkId: string,
    reason: PendingHintDiscardReason,
  ): Promise<PendingReceiveHintRecord | null> {
    return this.applyPatchUnchecked(txHash, accountAddress, networkId, {
      status: "discarded",
      discardReason: reason,
      lastCheckedAt: this.now(),
    })
  }

  /** Remove every record for `(accountAddress, networkId)` — for sign-out. */
  async clearForAccount(accountAddress: string, networkId: string): Promise<void> {
    await this.records.load()
    const lower = accountAddress.toLowerCase()
    const toDelete = this.records.list().filter(
      (r) => r.accountAddress.toLowerCase() === lower && r.networkId === networkId,
    )
    for (const record of toDelete) {
      await this.records.removeByKey(
        makeHintKey(record.networkId, record.accountAddress, record.txHash),
      )
    }
  }

  // ==========================================================================
  // Reads
  // ==========================================================================

  /** `status === 'pending'` records for the given scope. */
  listPending(accountAddress: string, networkId: string): PendingReceiveHintRecord[] {
    const lower = accountAddress.toLowerCase()
    return this.records.list().filter(
      (r) =>
        r.accountAddress.toLowerCase() === lower &&
        r.networkId === networkId &&
        r.status === "pending",
    )
  }

  /** Read a single record by composite key. */
  getRecord(
    txHash: string,
    accountAddress: string,
    networkId: string,
  ): PendingReceiveHintRecord | null {
    return this.records.getByKey(makeHintKey(networkId, accountAddress, txHash))
  }

  /** All persisted records (including promoted/discarded) — primarily for tests. */
  listAll(): PendingReceiveHintRecord[] {
    return this.records.list()
  }

  // ==========================================================================
  // Subscriptions
  // ==========================================================================

  onUpdated(listener: (record: PendingReceiveHintRecord) => void): () => void {
    return this.records.onUpdated(listener)
  }

  onListChanged(
    listener: (records: PendingReceiveHintRecord[]) => void,
  ): () => void {
    return this.records.onListChanged(listener)
  }
}

function oldestPending(
  records: PendingReceiveHintRecord[],
): PendingReceiveHintRecord | null {
  if (records.length === 0) return null
  let oldest = records[0]
  for (let i = 1; i < records.length; i++) {
    if (records[i].receivedAt < oldest.receivedAt) oldest = records[i]
  }
  return oldest
}
