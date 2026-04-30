/**
 * WithdrawalStore — On-device tracking for L2→L1 withdrawals.
 *
 * Mirror image of DepositStore: singleton backed by the shared RecordStore
 * kernel, persisted as a single JSON blob under one storage key, per-record
 * and list-changed listeners, newest-first listing.
 *
 * Keying lifecycle — withdrawals are always keyed by `localId`, generated when
 * the user taps Confirm. `l2TxHash` is stored on the record once the L2 burn is
 * mined and is used as a secondary lookup for tracker/relayer flows.
 *
 * This store does NOT extend DepositStore or share its DepositRecord shape
 * (see mobile-bridge-local-storage-architecture-requirements.md R1–R3). The
 * activity tab / linked-wallet detail merge both shapes via
 * BridgeActivityFeed.
 */

import type { IStorageAdapter } from "@obsidion/front-core"
import { isHash } from "viem"
import { RecordStore } from "../storage"
import {
  WITHDRAWAL_TERMINAL_PHASES,
  type WithdrawalPhase,
  type WithdrawalRecord,
} from "./types"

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
    PHASE_RANK[incoming.phase] >= PHASE_RANK[existing.phase]
      ? incoming.phase
      : existing.phase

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
        : (incoming.endTime ?? existing.endTime),
    stallStartedAt:
      existing.stallStartedAt != null && incoming.stallStartedAt != null
        ? Math.max(existing.stallStartedAt, incoming.stallStartedAt)
        : (incoming.stallStartedAt ?? existing.stallStartedAt),
  }
}

export class WithdrawalStore {
  private static instance: WithdrawalStore | null = null
  private store: RecordStore<WithdrawalRecord>

  private constructor(storage: IStorageAdapter) {
    this.store = new RecordStore<WithdrawalRecord>({
      storage,
      storageKey: KEY_WITHDRAWALS,
      keyOf: keyForRecord,
      sortBy: (r) => r.startTime,
      label: "WithdrawalStore",
    })
  }

  static get(storage?: IStorageAdapter): WithdrawalStore {
    if (!WithdrawalStore.instance) {
      if (!storage) {
        throw new Error("First call to WithdrawalStore.get() requires a storage adapter")
      }
      WithdrawalStore.instance = new WithdrawalStore(storage)
    }
    return WithdrawalStore.instance
  }

  async load(): Promise<void> {
    await this.store.load()
    await this.store.normalizeKeys(mergeWithdrawalRecords)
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

  // ============================================================================
  // Writes
  // ============================================================================

  /**
   * Create a fresh record (pre-mine). Caller supplies a full record including
   * the generated `localId`, which remains the stable persistence key.
   */
  async create(record: WithdrawalRecord): Promise<WithdrawalRecord> {
    await this.load()
    return this.store.setRecord(keyForRecord(record), this.stampTerminal(record))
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
      throw new Error(`WithdrawalStore.patch: no record for key ${currentKey}`)
    }
    const next: WithdrawalRecord = { ...existing, ...patch, localId: existing.localId }
    return this.store.setRecord(keyForRecord(next), this.stampTerminal(next))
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
        `WithdrawalStore.markMined: l2TxHash is not a valid 32-byte hex hash (${l2TxHash})`,
      )
    }
    await this.load()
    const existing = this.store.getByKey(localId.toLowerCase())
    if (!existing) {
      throw new Error(`WithdrawalStore.markMined: no record for localId ${localId}`)
    }
    const next: WithdrawalRecord = {
      ...existing,
      l2TxHash,
      blockNumber,
      rawAmount,
      phase: "l2_mined",
    }
    return this.store.setRecord(keyForRecord(next), next)
  }

  async remove(currentKey: string): Promise<void> {
    await this.load()
    const existing = this.get(currentKey)
    await this.store.removeByKey(existing ? keyForRecord(existing) : currentKey.toLowerCase())
  }

  async clearAll(): Promise<void> {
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
    const normalized = l2TxHash.toLowerCase()
    return (
      this.store
        .list()
        .find((record) => record.l2TxHash?.toLowerCase() === normalized) ?? null
    )
  }
}
