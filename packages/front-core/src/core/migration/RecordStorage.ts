import type { IStorageAdapter } from "../storages/adapter"
import { logger } from "../../utils/logger"
import { bestEffort, bestEffortSync, WalletError } from "../../engine/errors"

export interface RecordStorageOptions<TRecord> {
  storage: IStorageAdapter
  storageKey: string
  keyOf: (record: TRecord) => string
  sortBy?: (record: TRecord) => number
  label?: string
  normalize?: (record: TRecord, key: string) => TRecord
  strict?: boolean
  retryLoadOnReadError?: boolean
}

const describe = (err: unknown) => (err instanceof Error ? err.name : typeof err)

type UpdatedListener<TRecord> = (record: TRecord) => void
type ListChangedListener<TRecord> = (records: TRecord[]) => void

export class RecordStorage<TRecord> {
  private storage: IStorageAdapter
  private storageKey: string
  private keyOf: (record: TRecord) => string
  private sortBy?: (record: TRecord) => number
  private label: string
  private strict: boolean
  private normalize?: (record: TRecord, key: string) => TRecord
  private retryLoadOnReadError: boolean

  private records = new Map<string, TRecord>()
  private committed = new Map<string, TRecord>()
  private loaded = false
  private loadPromise: Promise<void> | null = null

  private persistChain: Promise<unknown> = Promise.resolve()

  // eslint-disable-next-line local/listener-set -- ZKM-1625
  private updatedListeners = new Set<UpdatedListener<TRecord>>()
  // eslint-disable-next-line local/listener-set -- ZKM-1625
  private listChangedListeners = new Set<ListChangedListener<TRecord>>()

  constructor(options: RecordStorageOptions<TRecord>) {
    this.storage = options.storage
    this.storageKey = options.storageKey
    this.keyOf = options.keyOf
    this.sortBy = options.sortBy
    this.label = options.label ?? "RecordStorage"
    this.strict = options.strict ?? false
    this.normalize = options.normalize
    this.retryLoadOnReadError = options.retryLoadOnReadError ?? false
  }

  async load(): Promise<void> {
    if (this.loaded) return
    if (this.loadPromise) return this.loadPromise

    this.loadPromise = (async () => {
      let rewritten = this.records.size > 0
      const read = await bestEffort(
        "storage.unavailable",
        this.storage
          .getItem(this.storageKey)
          .then((raw) => ({ raw }))
          .catch((error: unknown) => {
            throw new WalletError("storage.unavailable", this.label, { cause: describe(error) })
          }),
      )
      if (!read && this.retryLoadOnReadError) {
        this.loadPromise = null
        return
      }
      const raw = read ? read.raw : null
      try {
        if (raw !== null) {
          const parsed: unknown = JSON.parse(raw)
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
            throw new WalletError("storage.unavailable", "not a record map")
          const loaded = new Map<string, TRecord>()
          for (const [k, record] of Object.entries(parsed as Record<string, TRecord>)) {
            const normalized = () => (this.normalize ? this.normalize(record, k) : record)
            const next = this.retryLoadOnReadError
              ? normalized()
              : bestEffortSync<TRecord | undefined>(
                  "storage.unavailable",
                  () => {
                    try {
                      return normalized()
                    } catch (error) {
                      throw new WalletError("storage.unavailable", `${this.label} ${k}`, {
                        cause: describe(error),
                      })
                    }
                  },
                  undefined,
                )
            if (next === undefined) {
              rewritten = true
              continue
            }
            if (JSON.stringify(next) !== JSON.stringify(record)) rewritten = true
            loaded.set(k, next)
          }
          for (const [k, next] of loaded) {
            if (!this.records.has(k)) this.records.set(k, next)
          }
        }
      } catch {
        logger.warn(`[${this.label}] Saved records do not parse`)
        if (this.retryLoadOnReadError) {
          this.loadPromise = null
          return
        }
      }
      this.loaded = true
      this.committed = new Map(this.records)
      if (rewritten) await this.persist(false)
    })()

    await this.loadPromise
    if (!this.loaded) return
    this.emitListChanged()
  }

  isLoaded(): boolean {
    return this.loaded
  }

  async reload(): Promise<void> {
    if (this.loadPromise && !this.loaded) return this.loadPromise
    this.loaded = false
    this.loadPromise = null
    this.records.clear()
    return this.load()
  }

  private persist(strict: boolean = this.strict): Promise<void> {
    const next = this.persistChain.then(() => this.doPersist(strict))
    this.persistChain = Promise.allSettled([next])
    return next
  }

  private async doPersist(strict: boolean): Promise<void> {
    const snapshot = new Map(this.records)
    const obj: Record<string, TRecord> = {}
    for (const [k, record] of snapshot.entries()) {
      obj[k] = record
    }
    const write = this.storage.setItem(this.storageKey, JSON.stringify(obj)).then(() => {
      this.committed = snapshot
      if (!this.loaded && this.retryLoadOnReadError) this.loaded = true
    })
    if (strict) return write
    await bestEffort(
      "storage.unavailable",
      write.catch((error: unknown) => {
        throw new WalletError("storage.unavailable", this.label, { cause: describe(error) })
      }),
    )
  }

  getByKey(key: string): TRecord | null {
    return this.records.get(key) ?? null
  }

  entries(): [string, TRecord][] {
    return Array.from(this.records.entries())
  }

  list(): TRecord[] {
    const arr = Array.from(this.records.values())
    if (this.sortBy) {
      const sortBy = this.sortBy
      arr.sort((a, b) => sortBy(b) - sortBy(a))
    }
    return arr
  }

  async setRecord(key: string, record: TRecord, opts?: { strict?: boolean }): Promise<TRecord> {
    await this.load()
    this.records.set(key, record)
    try {
      await this.persist(opts?.strict || this.strict)
    } catch (err) {
      this.rollback(key, record)
      throw err
    }
    this.emitUpdated(record)
    this.emitListChanged()
    return record
  }

  async updateRecord(
    key: string,
    update: (current: TRecord | null) => TRecord | null,
    opts?: { strict?: boolean },
  ): Promise<TRecord | null> {
    if (!this.loaded) await this.load()
    const current = this.records.get(key) ?? null
    const next = update(current)
    if (!next) return current
    this.records.set(key, next)
    try {
      await this.persist(opts?.strict || this.strict)
    } catch (err) {
      this.rollback(key, next)
      throw err
    }
    this.emitUpdated(next)
    this.emitListChanged()
    return next
  }

  private rollback(key: string, written: TRecord): void {
    if (this.records.get(key) !== written) return
    const committed = this.committed.get(key)
    if (committed === undefined) this.records.delete(key)
    else this.records.set(key, committed)
  }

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
    await this.removeByKeyIf(key, () => true)
  }

  async removeByKeyIf(key: string, when: (current: TRecord) => boolean): Promise<boolean> {
    await this.load()
    const current = this.records.get(key)
    if (current === undefined || !when(current)) return false
    this.records.delete(key)
    try {
      await this.persist()
    } catch (err) {
      const committed = this.committed.get(key)
      if (committed !== undefined && !this.records.has(key)) this.records.set(key, committed)
      throw err
    }
    this.emitListChanged()
    return true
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
        nextRecords.set(derivedKey, mergeRecords ? mergeRecords(existing, record) : record)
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
      bestEffortSync(
        "invariant",
        () => {
          try {
            listener(record)
          } catch (error) {
            throw new WalletError("invariant", this.label, { cause: error })
          }
        },
        undefined,
      )
    }
  }

  private emitListChanged(): void {
    const snapshot = this.list()
    for (const listener of this.listChangedListeners) {
      bestEffortSync(
        "invariant",
        () => {
          try {
            listener(snapshot)
          } catch (error) {
            throw new WalletError("invariant", this.label, { cause: error })
          }
        },
        undefined,
      )
    }
  }

  protected deriveKey(record: TRecord): string {
    return this.keyOf(record)
  }
}
