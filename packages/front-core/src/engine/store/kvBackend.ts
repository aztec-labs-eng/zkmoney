import type { DatabaseBackend } from "./database"
import { mapRange, type StateMap } from "./mapRange"

/** The part of kv-store's map a `kvBackend` reads and writes. */
export interface KvMap extends StateMap {
  getManyAsync(keys: string[]): Promise<(string | undefined)[]>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}

/** A `DatabaseBackend` over a kv-store map, each call one transaction of the map's store. */
export function kvBackend(
  store: { transactionAsync<T>(callback: () => Promise<T>): Promise<T> },
  map: KvMap,
): DatabaseBackend {
  return {
    // A read outside a transaction would run inside one in flight and see its uncommitted writes.
    get: (key) => store.transactionAsync(() => map.getAsync(key)),
    getMany: (keys) => store.transactionAsync(() => map.getManyAsync([...keys])),
    range: (prefix, opts) => store.transactionAsync(() => mapRange(map, prefix, opts)),
    apply(ops) {
      return store.transactionAsync(async () => {
        for (const [key, value] of ops) {
          if (value === null) await map.delete(key)
          else await map.set(key, value)
        }
      })
    },
  }
}
