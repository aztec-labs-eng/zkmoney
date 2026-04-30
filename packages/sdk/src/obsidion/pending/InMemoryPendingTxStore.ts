/**
 * Default `IPendingTxStore` implementation backed by a `Map`.
 *
 * Used when no persistent store is injected — tests, web/Node consumers,
 * admin paths. Same passive-eviction semantics as the encrypted persistent
 * variant (`PendingTxStore` in front-core): records past `expiresAtMs` are
 * marked-not-deleted; `list()` and `get()` filter them out; `listExpired()`
 * exposes them to `TxLifecycleService.expireAndTerminalize`.
 */

import type {
  IPendingTxStore,
  PendingTxStoreListener,
} from "./IPendingTxStore.js"
import type { PendingTxRecord } from "./types.js"

export class InMemoryPendingTxStore implements IPendingTxStore {
  private readonly records = new Map<string, PendingTxRecord>()
  private readonly listeners = new Set<PendingTxStoreListener>()

  async create(record: PendingTxRecord): Promise<void> {
    this.records.set(record.txHash, record)
    this.notify(record.txHash)
  }

  async get(txHash: string): Promise<PendingTxRecord | undefined> {
    const record = this.records.get(txHash)
    if (record === undefined) return undefined
    if (this.isExpired(record)) return undefined
    return record
  }

  async list(): Promise<readonly PendingTxRecord[]> {
    const out: PendingTxRecord[] = []
    for (const record of this.records.values()) {
      if (!this.isExpired(record)) out.push(record)
    }
    return out
  }

  async listExpired(): Promise<readonly PendingTxRecord[]> {
    const out: PendingTxRecord[] = []
    for (const record of this.records.values()) {
      if (this.isExpired(record)) out.push(record)
    }
    return out
  }

  async patch(
    txHash: string,
    fields: Partial<Omit<PendingTxRecord, "txHash">>,
  ): Promise<boolean> {
    const existing = this.records.get(txHash)
    if (existing === undefined) return false
    this.records.set(txHash, { ...existing, ...fields })
    this.notify(txHash)
    return true
  }

  async remove(txHash: string): Promise<void> {
    if (this.records.delete(txHash)) {
      this.notify(txHash)
    }
  }

  async removeExpired(txHash: string): Promise<void> {
    if (this.records.delete(txHash)) {
      this.notify(txHash)
    }
  }

  onUpdated(listener: PendingTxStoreListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private notify(txHash: string): void {
    for (const listener of this.listeners) {
      try {
        listener(txHash)
      } catch (err) {
        // Swallow listener errors — one bad subscriber must not break the
        // service. Log at warn level.
        // eslint-disable-next-line no-console
        console.warn("[InMemoryPendingTxStore] listener threw:", err)
      }
    }
  }

  private isExpired(record: PendingTxRecord): boolean {
    return Date.now() >= record.expiresAtMs
  }
}
