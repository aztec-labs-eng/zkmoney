/**
 * TxRaceStorage — Encrypted, persistent record store for in-flight Cancel /
 * Speed Up race lifecycle.
 *
 * Singleton on top of `RecordStorage<TxRaceRecord>` wrapped through
 * `EncryptedStorageAdapter`. The encryption requirement is the same
 * argument as `PendingTxStore`: the record carries the `replacementTxHash`
 * and the cancel/speedup discriminator, both of which are user-correlatable
 * metadata.
 *
 * Lifetime: written by `TxLifecycleService.startRace` at submit-time; cleared
 * (record overwritten with terminal fields) on terminal classification by
 * the unified polling loop. The blob persists across the terminal write so
 * the activity feed can render the final outcome until the corresponding
 * `TransactionStorage` row is what UI consumers read instead. Cleanup of
 * stale terminal records is left to a future sweeper — for v1 we accept
 * a slow accumulation under MAX_TX_LIFETIME (~24h) per record.
 */

import type { ReplacementLegKind, TxRaceErrorReason, TxRaceTerminalState } from "@obsidion/sdk"

import { RecordStorage } from "../bridge/RecordStorage"
import { getActiveNetworkId } from "../../activeNetworkId"
import type { IStorageAdapter } from "../../storages/adapter"
import { EncryptedStorageAdapter } from "../../storages/EncryptedStorageAdapter"

const KEY_TX_RACE = "@obsidion/tx-race/records"

/**
 * The record shape governing a Cancel / Speed Up race lifecycle.
 *
 * `kind`        — discriminates which leg the user initiated.
 * `feeMultiplier` — 2.5 for cancel; 1.5 / 2 / 3 for speedup. The originator
 *                   captures the bump factor used at submit-time so post-hoc
 *                   review can reason about the race even after the row is
 *                   terminalized.
 * `status`      — `'submitting'` while `node.sendTx` is in flight (covers the
 *                  duplicate-nullifier rejection branch); `'racing'` once the
 *                  node accepted both txs and the polling loop is watching
 *                  both legs; absent fields after a terminal write.
 * `submittedAt` — ms wall-clock for the moment we wrote `'submitting'`.
 * `deadlineAt`  — `submittedAt + 90_000`. After the deadline the polling loop
 *                  drops cadence to 5s and exposes `isStillPending: true`.
 * `terminalState`/`errorReason`/`terminalAt` — populated on terminal write.
 */
export interface TxRaceRecord {
  readonly originalTxHash: string
  readonly replacementTxHash?: string
  /**
   * Replacement-leg kind only — describes which kind of replacement leg the
   * user initiated. `TxRaceRecord` describes a race, never an original tx,
   * so flow kinds (`"send" | "withdraw" | "paylink-create"`) are
   * structurally invalid here and rejected by the type system.
   */
  readonly kind: ReplacementLegKind
  readonly feeMultiplier: number
  readonly status: "submitting" | "racing"
  readonly submittedAt: number
  readonly deadlineAt: number
  readonly terminalState?: TxRaceTerminalState
  readonly errorReason?: TxRaceErrorReason
  readonly terminalAt?: number
  /** Incremented on each reorg reopen; stale forward writes carry an older epoch. */
  readonly reorgEpoch?: number
  /** Network the race was created on (rollup L1 address). Unset only pre-boot. */
  readonly networkId?: string
}

type UpdatedListener = (record: TxRaceRecord) => void
type ListChangedListener = (records: TxRaceRecord[]) => void

function keyForRecord(record: TxRaceRecord): string {
  return record.originalTxHash.toLowerCase()
}

export class TxRaceStorage {
  private static instance: TxRaceStorage | null = null
  private store: RecordStorage<TxRaceRecord>

  private constructor(adapter: EncryptedStorageAdapter) {
    this.store = new RecordStorage<TxRaceRecord>({
      storage: adapter,
      storageKey: KEY_TX_RACE,
      keyOf: keyForRecord,
      sortBy: (r) => r.submittedAt,
      label: "TxRaceStorage",
    })
  }

  /**
   * Singleton accessor. The adapter MUST be an `EncryptedStorageAdapter` —
   * mirrors the brand-check in `PendingTxStore`. First call must pass
   * an adapter; subsequent calls return the same instance.
   */
  static get(storage?: IStorageAdapter): TxRaceStorage {
    if (!TxRaceStorage.instance) {
      if (!storage) {
        throw new Error("First call to TxRaceStorage.get() requires a storage adapter")
      }
      if (!EncryptedStorageAdapter.isEncrypted(storage)) {
        throw new Error(
          "TxRaceStorage requires an EncryptedStorageAdapter — passing a plain " +
            "IStorageAdapter is rejected because the persisted record contains " +
            "the replacement tx hash and cancel/speedup discriminator.",
        )
      }
      TxRaceStorage.instance = new TxRaceStorage(storage)
    }
    return TxRaceStorage.instance
  }

  // ============================================================================
  // Lifecycle
  // ============================================================================

  async load(): Promise<void> {
    return this.store.load()
  }

  // ============================================================================
  // Reads
  // ============================================================================

  /** Lookup by original tx hash; returns null if no race exists for that hash. */
  get(originalTxHash: string): TxRaceRecord | null {
    return this.store.getByKey(originalTxHash.toLowerCase())
  }

  list(): TxRaceRecord[] {
    return this.store.list()
  }

  // ============================================================================
  // Writes
  // ============================================================================

  /**
   * Insert or overwrite the record at `originalTxHash`. The kernel
   * `RecordStorage` performs the keyOf normalization but we pass it
   * explicitly to keep the call site self-evident.
   */
  async create(record: TxRaceRecord): Promise<TxRaceRecord> {
    const stamped = { ...record, networkId: record.networkId ?? getActiveNetworkId() }
    return this.store.setRecord(keyForRecord(stamped), stamped)
  }

  /**
   * Patch an existing record. Throws if no record exists for the given hash —
   * callers (TxLifecycleService) only patch in code paths that just observed
   * the record. Reorg-epoch guard: once reopened (`reorgEpoch > 0`), a patch
   * not carrying the matching epoch is stale and no-ops.
   */
  async patch(
    originalTxHash: string,
    fields: Partial<Omit<TxRaceRecord, "originalTxHash">>,
  ): Promise<TxRaceRecord> {
    await this.store.load()
    const key = originalTxHash.toLowerCase()
    const existing = this.store.getByKey(key)
    if (!existing) {
      throw new Error(`TxRaceStorage.patch: no record for ${originalTxHash}`)
    }
    const epoch = existing.reorgEpoch ?? 0
    if (epoch > 0 && (fields.reorgEpoch ?? 0) !== epoch) return existing
    const next: TxRaceRecord = { ...existing, ...fields }
    return this.store.setRecord(key, next)
  }

  /**
   * Reorg reopen: a `mined-as-*` terminal returns to the watched `racing`
   * state with cleared terminal fields and a bumped `reorgEpoch` — the mined
   * leg's inclusion was reorged, so the receipt-by-txHash rule re-resolves the
   * race. Other terminals and non-terminal records are returned unchanged;
   * unknown hashes return null.
   */
  async reopen(originalTxHash: string): Promise<TxRaceRecord | null> {
    await this.store.load()
    const key = originalTxHash.toLowerCase()
    const existing = this.store.getByKey(key)
    if (!existing) return null
    if (
      existing.terminalState !== "mined-as-original" &&
      existing.terminalState !== "mined-as-replacement"
    ) {
      return existing
    }
    const next: TxRaceRecord = {
      ...existing,
      status: "racing",
      terminalState: undefined,
      errorReason: undefined,
      terminalAt: undefined,
      reorgEpoch: (existing.reorgEpoch ?? 0) + 1,
    }
    return this.store.setRecord(key, next)
  }

  async remove(originalTxHash: string): Promise<void> {
    await this.store.removeByKey(originalTxHash.toLowerCase())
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
}
