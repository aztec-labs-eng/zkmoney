/**
 * WithdrawalStorage — On-device tracking for L2→L1 withdrawals.
 *
 * Mirror image of DepositStorage: singleton backed by the shared RecordStorage
 * kernel, persisted as a single JSON blob under one storage key, per-record
 * and list-changed listeners, newest-first listing.
 *
 * Keying lifecycle — withdrawals are always keyed by `localId`, generated when
 * the user taps Confirm. `l2TxHash` is stored on the record once the L2 burn is
 * mined and is used as a secondary lookup for tracker/relayer flows.

 *
 * This store does NOT extend DepositStorage or share its DepositRecord shape.
 * The activity tab / linked-wallet detail merge both shapes via
 * ActivityFeed.
 */

import type { IStorageAdapter } from "../../storages/adapter"
import { isHash } from "viem"
import {
  WITHDRAWAL_TERMINAL_PHASES,
  type WithdrawalCancelReason,
  type WithdrawalPhase,
  type WithdrawalRecord,
} from "./types"
import { RecordStorage } from "./RecordStorage"

const CANCEL_REASON_ERROR_MESSAGES: Record<WithdrawalCancelReason, string> = {
  "before-signing": "Cancelled before signing",
  "via-on-chain-race": "Cancelled via on-chain race",
}

const KEY_WITHDRAWALS = "@obsidion/withdrawals/records"

type UpdatedListener = (record: WithdrawalRecord) => void
type ListChangedListener = (records: WithdrawalRecord[]) => void

function keyForRecord(record: WithdrawalRecord): string {
  return record.localId.toLowerCase()
}

const PHASE_RANK: Record<WithdrawalPhase, number> = {
  submitting: 0,
  l2_mined: 1,
  awaiting_proven: 2,
  finalizing_l1: 3,
  failed: 4,
  done: 5,
}

function mergeWithdrawalRecords(
  existing: WithdrawalRecord,
  incoming: WithdrawalRecord,
): WithdrawalRecord {
  const phase =
    PHASE_RANK[incoming.phase] >= PHASE_RANK[existing.phase] ? incoming.phase : existing.phase

  return {
    ...existing,
    ...incoming,
    localId: existing.localId,
    phase,
    l2TxHash: incoming.l2TxHash ?? existing.l2TxHash,
    blockNumber: incoming.blockNumber ?? existing.blockNumber,
    rawAmount: incoming.rawAmount ?? existing.rawAmount,
    jobId: incoming.jobId ?? existing.jobId,
    l1TxHash: incoming.l1TxHash ?? existing.l1TxHash,
    error: incoming.error ?? existing.error,
    endTime:
      existing.endTime != null && incoming.endTime != null
        ? Math.max(existing.endTime, incoming.endTime)
        : incoming.endTime ?? existing.endTime,
    stallStartedAt:
      existing.stallStartedAt != null && incoming.stallStartedAt != null
        ? Math.max(existing.stallStartedAt, incoming.stallStartedAt)
        : incoming.stallStartedAt ?? existing.stallStartedAt,
  }
}

export class WithdrawalStorage {
  private static instance: WithdrawalStorage | null = null
  private store: RecordStorage<WithdrawalRecord>
  /** Secondary index: lowercased l2TxHash → record localId. */
  private l2TxHashIndex = new Map<string, string>()

  private constructor(storage: IStorageAdapter) {
    this.store = new RecordStorage<WithdrawalRecord>({
      storage,
      storageKey: KEY_WITHDRAWALS,
      keyOf: keyForRecord,
      sortBy: (r) => r.startTime,
      label: "WithdrawalStorage",
    })
  }

  static get(storage?: IStorageAdapter): WithdrawalStorage {
    if (!WithdrawalStorage.instance) {
      if (!storage) {
        throw new Error("First call to WithdrawalStorage.get() requires a storage adapter")
      }
      WithdrawalStorage.instance = new WithdrawalStorage(storage)
    }
    return WithdrawalStorage.instance
  }

  async load(): Promise<void> {
    await this.store.load()
    await this.store.normalizeKeys(mergeWithdrawalRecords)
    this.rebuildL2TxHashIndex()
  }

  // ============================================================================
  // Reads
  // ============================================================================

  /** Get by stable localId, or by l2TxHash for compatibility with tracker/UI handles. */
  get(keyOrHash: string): WithdrawalRecord | null {
    const key = keyOrHash.toLowerCase()
    return this.store.getByKey(key) ?? this.findByL2TxHash(key)
  }

  /** Convenience: look up by l2TxHash specifically (used by tracker dedupe). */
  getByL2TxHash(l2TxHash: string): WithdrawalRecord | null {
    return this.findByL2TxHash(l2TxHash.toLowerCase())
  }

  list(): WithdrawalRecord[] {
    return this.store.list()
  }

  /**
   * Records in a terminal phase (`done`, `failed`) — the only ones a backup
   * needs to surface, since in-flight withdrawals resume from their tracker.
   * Reuses the exported `WITHDRAWAL_TERMINAL_PHASES`; provided for API symmetry
   * with `DepositStorage.listTerminal()`.
   */
  listTerminal(): WithdrawalRecord[] {
    return this.store.list().filter((r) => WITHDRAWAL_TERMINAL_PHASES.has(r.phase))
  }

  // ============================================================================
  // Writes
  // ============================================================================

  /**
   * Create a fresh record (pre-mine). Caller supplies a full record including
   * the generated `localId`, which remains the stable persistence key.
   */
  async create(record: WithdrawalRecord): Promise<WithdrawalRecord> {
    await this.load()
    const stamped = this.stampTerminal(record)
    const stored = await this.store.setRecord(keyForRecord(stamped), stamped)
    this.indexAddIfPresent(stored)
    return stored
  }

  /**
   * Insert a record only if its `localId` key is not already present; otherwise
   * skip (the live record wins — we never overwrite). Returns `true` when a new
   * record was inserted, `false` when an existing record was left untouched.
   *
   * `load()` runs first because `RecordStorage.getByKey` reads the in-memory Map
   * without loading; on a fresh process that would read empty and risk
   * clobbering a live record. Mirrors how `create` / `markMined` load before
   * reading, and keeps the l2TxHash secondary index in sync on insert.
   */
  async insertIfAbsent(record: WithdrawalRecord): Promise<boolean> {
    await this.load()

    const key = keyForRecord(record)
    if (this.store.getByKey(key)) return false

    const stored = await this.store.setRecord(key, record)
    this.indexAddIfPresent(stored)
    return true
  }

  /**
   * Patch an existing record by stable `localId` or secondary `l2TxHash`.
   * Unknown key throws.
   */
  async patch(
    currentKey: string,
    patch: Partial<WithdrawalRecord> & Pick<WithdrawalRecord, "phase">,
  ): Promise<WithdrawalRecord> {
    await this.load()
    const existing = this.get(currentKey)
    if (!existing) {
      throw new Error(`WithdrawalStorage.patch: no record for key ${currentKey}`)
    }
    const next: WithdrawalRecord = { ...existing, ...patch, localId: existing.localId }
    const stamped = this.stampTerminal(next)
    const stored = await this.store.setRecord(keyForRecord(stamped), stamped)
    this.indexReplace(existing.l2TxHash, stored)
    return stored
  }

  /**
   * Persist the mined L2 burn data while keeping the record keyed by localId.
   */
  async markMined(
    localId: string,
    l2TxHash: string,
    blockNumber: number,
    rawAmount: string,
  ): Promise<WithdrawalRecord> {
    // Fail fast on a malformed hash — silently storing a non-0x / non-hex
    // string will trip the outbox lookup later under the guise of "relayer
    // couldn't find the message" and mask the real root cause.
    if (!isHash(l2TxHash)) {
      throw new Error(
        `WithdrawalStorage.markMined: l2TxHash is not a valid 32-byte hex hash (${l2TxHash})`,
      )
    }
    await this.load()
    const existing = this.store.getByKey(localId.toLowerCase())
    if (!existing) {
      throw new Error(`WithdrawalStorage.markMined: no record for localId ${localId}`)
    }
    const next: WithdrawalRecord = {
      ...existing,
      l2TxHash,
      blockNumber,
      rawAmount,
      phase: "l2_mined",
    }
    const stored = await this.store.setRecord(keyForRecord(next), next)
    this.indexReplace(existing.l2TxHash, stored)
    return stored
  }

  /**
   * Cancel an in-flight withdrawal by stable `localId`. Patches `phase` to
   * `"failed"` with `cancelReason` set so the activity-row presenter can
   * distinguish a user-driven cancel from a generic L1-redeem failure. The
   * existing `error` field carries a descriptive message; consumers reading
   * `error` directly continue to see human copy.
   *
   * Late-event guard: a `cancelByLocalId` firing AFTER the row reached
   * `done` (L1 redeem succeeded) is silently no-op'd, returning the
   * existing record. `patch()` does NOT go through `mergeWithdrawalRecords`,
   * so without this guard a late race-terminal subscriber event could flip a
   * successful withdrawal to `"failed"` — which would be a regression in the
   * UX (a completed withdrawal must never retroactively appear cancelled).
   */
  async cancelByLocalId(
    localId: string,
    cancelReason: WithdrawalCancelReason,
  ): Promise<WithdrawalRecord> {
    await this.load()
    const existing = this.get(localId)
    if (!existing) {
      throw new Error(`WithdrawalStorage.cancelByLocalId: no record for key ${localId}`)
    }
    // Late-event guard: a `done` row outranks any cancel.
    if (existing.phase === "done") return existing
    // Idempotence guard for already-cancelled rows.
    // Without this, a stale pre-submit cancel route arriving after a
    // `via-on-chain-race` race-terminal would clobber the canonical
    // race cancelReason with `before-signing`, scrambling the UI's
    // "Cancelled (cancellation-tx)" vs "Cancelled (off-chain)" copy.
    // The first cancel wins; subsequent cancels return the existing row.
    if (existing.phase === "failed" && existing.cancelReason !== undefined) {
      return existing
    }
    return this.patch(localId, {
      phase: "failed",
      cancelReason,
      error: CANCEL_REASON_ERROR_MESSAGES[cancelReason],
    })
  }

  async remove(currentKey: string): Promise<void> {
    await this.load()
    const existing = this.get(currentKey)
    if (existing) this.indexRemove(existing.l2TxHash)
    await this.store.removeByKey(existing ? keyForRecord(existing) : currentKey.toLowerCase())
  }

  async clearAll(): Promise<void> {
    this.l2TxHashIndex.clear()
    await this.store.clearAll()
  }

  // ============================================================================
  // Subscriptions
  // ============================================================================

  onUpdated(listener: UpdatedListener): () => void {
    return this.store.onUpdated(listener)
  }

  onListChanged(listener: ListChangedListener): () => void {
    return this.store.onListChanged(listener)
  }

  // ============================================================================
  // Internal
  // ============================================================================

  /**
   * Auto-stamp `endTime` on terminal-phase transitions. Idempotent: preserves
   * a pre-existing `endTime` so the first terminal-entry timestamp sticks.
   */
  private stampTerminal(record: WithdrawalRecord): WithdrawalRecord {
    if (WITHDRAWAL_TERMINAL_PHASES.has(record.phase as WithdrawalPhase) && !record.endTime) {
      return { ...record, endTime: Date.now() }
    }
    return record
  }

  private findByL2TxHash(l2TxHash: string): WithdrawalRecord | null {
    const localId = this.l2TxHashIndex.get(l2TxHash.toLowerCase())
    if (!localId) return null
    return this.store.getByKey(localId) ?? null
  }

  // ---- Secondary-index maintenance --------------------------------------

  private rebuildL2TxHashIndex(): void {
    this.l2TxHashIndex.clear()
    for (const record of this.store.list()) {
      this.indexAddIfPresent(record)
    }
  }

  private indexAddIfPresent(record: WithdrawalRecord): void {
    if (record.l2TxHash) {
      this.l2TxHashIndex.set(record.l2TxHash.toLowerCase(), keyForRecord(record))
    }
  }

  private indexRemove(l2TxHash: string | undefined): void {
    if (l2TxHash) {
      this.l2TxHashIndex.delete(l2TxHash.toLowerCase())
    }
  }

  /**
   * Adjust the index when a record's l2TxHash may have changed (patch /
   * markMined). Removes the prior mapping if the hash changed, then adds the
   * new one if present.
   */
  private indexReplace(previousHash: string | undefined, next: WithdrawalRecord): void {
    const nextHash = next.l2TxHash?.toLowerCase()
    const prevHash = previousHash?.toLowerCase()
    if (prevHash && prevHash !== nextHash) {
      this.l2TxHashIndex.delete(prevHash)
    }
    this.indexAddIfPresent(next)
  }
}
