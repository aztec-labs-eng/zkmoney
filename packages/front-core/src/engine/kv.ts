/**
 * The storage a persistent store runs over: sync reads from an in-memory copy, writes applied to
 * that copy at once and saved in call order. `setItem`/`removeItem` save in the background;
 * `commitTransaction` and `batch` resolve once their writes are durable, all or none.
 */
export interface KvStore {
  getItem(key: string): string | null
  keys(): string[]
  setItem(key: string, value: string): void
  removeItem(key: string): void
  /** Writes `ops` as one transaction; `null` removes. */
  commitTransaction(ops: readonly KvOp[]): Promise<void>
  /** Runs `write` synchronously and saves every write it makes as one transaction. */
  batch(write: () => void): Promise<void>
}

export type KvOp = readonly [key: string, value: string | null]

/** A `KvStore` that keeps nothing past the process. `entries` is shared, so a test can inspect it. */
export function createMemoryKv(entries: Map<string, string> = new Map()): KvStore {
  let batching = false
  const apply = (ops: readonly KvOp[]) => {
    for (const [key, value] of ops) {
      if (value === null) entries.delete(key)
      else entries.set(key, value)
    }
  }
  return {
    getItem: (key) => entries.get(key) ?? null,
    keys: () => [...entries.keys()],
    setItem: (key, value) => apply([[key, value]]),
    removeItem: (key) => apply([[key, null]]),
    commitTransaction(ops) {
      apply(ops)
      return Promise.resolve()
    },
    batch(write) {
      if (batching) {
        write()
        return Promise.resolve()
      }
      const before = new Map(entries)
      batching = true
      try {
        write()
      } catch (e) {
        entries.clear()
        for (const [key, value] of before) entries.set(key, value)
        throw e
      } finally {
        batching = false
      }
      return Promise.resolve()
    },
  }
}

/** `kv` under `prefix`: keys outside it are invisible, and keys inside read without it. */
export function prefixedKv(kv: KvStore, prefix: string): KvStore {
  const at = (key: string) => prefix + key
  return {
    getItem: (key) => kv.getItem(at(key)),
    keys: () =>
      kv
        .keys()
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length)),
    setItem: (key, value) => kv.setItem(at(key), value),
    removeItem: (key) => kv.removeItem(at(key)),
    commitTransaction: (ops) => kv.commitTransaction(ops.map(([key, value]) => [at(key), value])),
    batch: (write) => kv.batch(write),
  }
}
