/**
 * RecordStorage — Generic persistence + subscription kernel for domain stores.
 *
 * Extracted from DepositStorage so DepositStorage and WithdrawalStorage
 * share one implementation of:
 *   - lazy load-from-storage with shared promise to prevent double-load
 *   - single-key persistence as a JSON object keyed by the record's
 *     caller-chosen string key
 *   - per-record `onUpdated` listeners and full-list `onListChanged` listeners
 *     with error isolation so one bad listener can't kill the loop
 *   - atomic rekey for domains whose canonical key changes over a record's
 *     lifecycle
 *
 * Domain-specific concerns (terminal-phase `endTime` stamping, merge-with-fallback
 * semantics, key normalization like `toLowerCase()`, TTL/revival logic) stay on
 * the domain store; this kernel knows nothing about phases or records beyond
 * the `keyOf` function caller supplies.
 */

import type { IStorageAdapter } from "../../storages/adapter"

export interface RecordStorageOptions<TRecord> {
  storage: IStorageAdapter
  storageKey: string
  /** Derive the persistence key from a record. Caller normalizes (e.g. lowercase). */
  keyOf: (record: TRecord) => string
  /** Optional: compute a sort value (higher first) for `list()`. Default: insertion order. */
  sortBy?: (record: TRecord) => number
  /** Label used in console warnings. Defaults to "RecordStorage". */
  label?: string
}

type UpdatedListener<TRecord> = (record: TRecord) => void
type ListChangedListener<TRecord> = (records: TRecord[]) => void

export class RecordStorage<TRecord> {
  private storage: IStorageAdapter
  private storageKey: string
  private keyOf: (record: TRecord) => string
  private sortBy?: (record: TRecord) => number
  private label: string

  private records = new Map<string, TRecord>()
  private loaded = false
  private loadPromise: Promise<void> | null = null

  /**
   * Serializes `persist()` calls so concurrent writers (resumeAll fan-out,
   * tick's applyJobStatus, useWithdrawFlow.markMined) can't interleave their
   * JSON.stringify → setItem round trips. Each mutation chains onto the
   * previous one via this promise; failures are caught inside `persist()`
   * so one bad write doesn't poison the chain.
   */
  private persistChain: Promise<void> = Promise.resolve()

  private updatedListeners = new Set<UpdatedListener<TRecord>>()
  private listChangedListeners = new Set<ListChangedListener<TRecord>>()

  constructor(options: RecordStorageOptions<TRecord>) {
    this.storage = options.storage
    this.storageKey = options.storageKey
    this.keyOf = options.keyOf
    this.sortBy = options.sortBy
    this.label = options.label ?? "RecordStorage"
  }

  // ============================================================================
  // Persistence
  // ============================================================================

  async load(): Promise<void> {
    if (this.loaded) return
    if (this.loadPromise) return this.loadPromise

    this.loadPromise = (async () => {
      try {
        const raw = await this.storage.getItem(this.storageKey)
        if (raw) {
          const parsed = JSON.parse(raw) as Record<string, TRecord>
          for (const [k, record] of Object.entries(parsed)) {
            this.records.set(k, record)
          }
        }
      } catch (err) {
        console.warn(`[${this.label}] Failed to load from storage:`, err)
      } finally {
        this.loaded = true
      }
    })()

    await this.loadPromise
    // Emit listChanged once after the initial load so subscribers that ran
    // `store.list()` before load completed can pick up the real state
    // without waiting for the next write.
    this.emitListChanged()
  }

  /**
   * Serialize the JSON write via persistChain so concurrent callers can't
   * interleave setItem calls (which would last-write-win against each other
   * on AsyncStorage).
   */
  private persist(): Promise<void> {
    const next = this.persistChain
      .catch(() => {})
      .then(() => this.doPersist())
    this.persistChain = next
    return next
  }

  private async doPersist(): Promise<void> {
    const obj: Record<string, TRecord> = {}
    for (const [k, record] of this.records.entries()) {
      obj[k] = record
    }
    try {
      await this.storage.setItem(this.storageKey, JSON.stringify(obj))
    } catch (err) {
      console.warn(`[${this.label}] Failed to persist:`, err)
    }
  }

  // ============================================================================
  // Reads
  // ============================================================================

  getByKey(key: string): TRecord | null {
    return this.records.get(key) ?? null
  }

  list(): TRecord[] {
    const arr = Array.from(this.records.values())
    if (this.sortBy) {
      const sortBy = this.sortBy
      arr.sort((a, b) => sortBy(b) - sortBy(a))
    }
    return arr
  }

  // ============================================================================
  // Writes
  // ============================================================================

  /**
   * Insert or replace the record at `key`. The caller owns any merge / fallback
   * semantics and any terminal-phase stamping; this kernel just stores what it
   * is given.
   */
  async setRecord(key: string, record: TRecord): Promise<TRecord> {
    await this.load()
    this.records.set(key, record)
    await this.persist()
    this.emitUpdated(record)
    this.emitListChanged()
    return record
  }

  /**
   * Move a record from `oldKey` to `newKey` and replace its contents with
   * `record`. Used when the canonical key of a record changes over its
<<<<<<<< HEAD:packages/mobile/wallet-mobile/src/platform/storage/RecordStore.ts
   * lifecycle. If `oldKey === newKey` this behaves like `setRecord`.
========
   * lifecycle (e.g. WithdrawalStorage transitions from a pre-mine `localId`
   * to the `l2TxHash` once the L2 tx is mined). If `oldKey === newKey` this
   * behaves like `setRecord`.
>>>>>>>> alpha:packages/front-core/src/core/services/bridge/RecordStorage.ts
   */
  async rekey(oldKey: string, newKey: string, record: TRecord): Promise<TRecord> {
    await this.load()
    if (oldKey !== newKey) {
      this.records.delete(oldKey)
    }
    this.records.set(newKey, record)
    await this.persist()
    this.emitUpdated(record)
    this.emitListChanged()
    return record
  }

  async removeByKey(key: string): Promise<void> {
    await this.load()
    if (this.records.delete(key)) {
      await this.persist()
      this.emitListChanged()
    }
  }

  async clearAll(): Promise<void> {
    this.records.clear()
    await this.storage.removeItem(this.storageKey)
    this.emitListChanged()
  }

  async replaceAll(records: TRecord[]): Promise<TRecord[]> {
    await this.load()
    this.records.clear()
    for (const record of records) {
      this.records.set(this.keyOf(record), record)
    }
    await this.persist()
    for (const record of records) {
      this.emitUpdated(record)
    }
    this.emitListChanged()
    return records
  }

  async normalizeKeys(
    mergeRecords?: (existing: TRecord, incoming: TRecord) => TRecord,
  ): Promise<TRecord[]> {
    await this.load()

    let changed = false
    const nextRecords = new Map<string, TRecord>()

    for (const [currentKey, record] of this.records.entries()) {
      const derivedKey = this.keyOf(record)
      if (currentKey !== derivedKey) {
        changed = true
      }

      const existing = nextRecords.get(derivedKey)
      if (existing) {
        changed = true
        nextRecords.set(
          derivedKey,
          mergeRecords ? mergeRecords(existing, record) : record,
        )
      } else {
        nextRecords.set(derivedKey, record)
      }
    }

    if (!changed) {
      return this.list()
    }

    this.records = nextRecords
    await this.persist()
    this.emitListChanged()
    return this.list()
  }

  // ============================================================================
  // Subscriptions
  // ============================================================================

  onUpdated(listener: UpdatedListener<TRecord>): () => void {
    this.updatedListeners.add(listener)
    return () => {
      this.updatedListeners.delete(listener)
    }
  }

  onListChanged(listener: ListChangedListener<TRecord>): () => void {
    this.listChangedListeners.add(listener)
    return () => {
      this.listChangedListeners.delete(listener)
    }
  }

  private emitUpdated(record: TRecord): void {
    for (const listener of this.updatedListeners) {
      try {
        listener(record)
      } catch (err) {
        console.warn(`[${this.label}] updated listener error:`, err)
      }
    }
  }

  private emitListChanged(): void {
    const snapshot = this.list()
    for (const listener of this.listChangedListeners) {
      try {
        listener(snapshot)
      } catch (err) {
        console.warn(`[${this.label}] listChanged listener error:`, err)
      }
    }
  }

  /**
   * Suppress `keyOf` lint warnings for kernels that never invoke it
   * (subclasses that always pass the key explicitly via setRecord/rekey).
   * Exposed for the niche case where a caller wants to re-derive the key
   * from a record.
   */
  protected deriveKey(record: TRecord): string {
    return this.keyOf(record)
  }
}
