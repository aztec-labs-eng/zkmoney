/**
 * WithdrawalStorage — On-device tracking for L2→L1 withdrawals.
 *
 * Mirror image of DepositStorage: singleton backed by the shared RecordStorage
 * kernel, persisted as a single JSON blob under one storage key, per-record
 * and list-changed listeners, newest-first listing.
 *
 * Keying lifecycle — withdrawals are keyed by `localId` from the moment the
 * user taps Confirm, and rekey to `l2TxHash` once the L2 tx is mined. The
 * pre-mine window exists so a crash between `WithdrawalStorage.upsert` and
 * `bridgeService.exitToL1Private` returning is still recoverable on launch.
 *
 * This store does NOT extend DepositStorage or share its DepositRecord shape
 * (see mobile-bridge-local-storage-architecture-requirements.md R1–R3). The
 * activity tab / linked-wallet detail merge both shapes via
 * BridgeActivityFeed.
 */

import type { IStorageAdapter } from "../../storages/adapter"
import { isHash } from "viem"
import { RecordStorage } from "./RecordStorage"
import {
  WITHDRAWAL_TERMINAL_PHASES,
  type WithdrawalPhase,
  type WithdrawalRecord,
} from "./types"

const KEY_WITHDRAWALS = "@obsidion/withdrawals/records"

type UpdatedListener = (record: WithdrawalRecord) => void
type ListChangedListener = (records: WithdrawalRecord[]) => void

/**
 * Key derivation: prefer `l2TxHash` (lowercased) once known, fall back to
 * `localId` pre-mine. Both namespaces are disjoint in practice (localId is a
 * UUID; l2TxHash is 0x-prefixed hex), so the two-phase keying cannot collide.
 */
function keyForRecord(record: WithdrawalRecord): string {
  return (record.l2TxHash ?? record.localId).toLowerCase()
}

export class WithdrawalStorage {
  private static instance: WithdrawalStorage | null = null
  private store: RecordStorage<WithdrawalRecord>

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
    return this.store.load()
  }

  // ============================================================================
  // Reads
  // ============================================================================

  /** Get by localId or l2TxHash (whichever is the record's current key). */
  get(keyOrHash: string): WithdrawalRecord | null {
    return this.store.getByKey(keyOrHash.toLowerCase())
  }

  /** Convenience: look up by l2TxHash specifically (used by tracker dedupe). */
  getByL2TxHash(l2TxHash: string): WithdrawalRecord | null {
    return this.store.getByKey(l2TxHash.toLowerCase())
  }

  list(): WithdrawalRecord[] {
    return this.store.list()
  }

  // ============================================================================
  // Writes
  // ============================================================================

  /**
   * Create a fresh record (pre-mine). Caller supplies a full record including
   * the generated `localId`. The key is the localId until `markMined` transitions.
   */
  async create(record: WithdrawalRecord): Promise<WithdrawalRecord> {
    return this.store.setRecord(keyForRecord(record), this.stampTerminal(record))
  }

  /**
   * Patch an existing record by its current key (either `localId` pre-mine
   * or `l2TxHash` post-mine). Unknown key throws.
   */
  async patch(
    currentKey: string,
    patch: Partial<WithdrawalRecord> & Pick<WithdrawalRecord, "phase">,
  ): Promise<WithdrawalRecord> {
    await this.store.load()
    const key = currentKey.toLowerCase()
    const existing = this.store.getByKey(key)
    if (!existing) {
      throw new Error(`WithdrawalStorage.patch: no record for key ${currentKey}`)
    }
    const next: WithdrawalRecord = { ...existing, ...patch }
    return this.store.setRecord(key, this.stampTerminal(next))
  }

  /**
   * Transition a record from its pre-mine `localId` key to the post-mine
   * `l2TxHash` key. Atomic: the old key is removed and the new key is set
   * in the same persistence write.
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
    await this.store.load()
    const oldKey = localId.toLowerCase()
    const existing = this.store.getByKey(oldKey)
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
    const newKey = l2TxHash.toLowerCase()
    return this.store.rekey(oldKey, newKey, next)
  }

  async remove(currentKey: string): Promise<void> {
    await this.store.removeByKey(currentKey.toLowerCase())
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
}
