// Per-device cache of the eligible-address tree's hashed Merkle layers, so the minute of Poseidon2
// the layer build costs is paid once instead of on every page load. One record, keyed by the tree
// root: a rotated root misses and is overwritten, so no stale tree lingers. Best-effort throughout
// — IndexedDB is unavailable in some private windows and may refuse the write; a miss only means
// tree-worker.ts hashes the layers again.

/** Packed layers (wire.ts), leaves first, as tree-worker.ts posts them. */
export type PackedLayers = Uint8Array[]

interface CachedTree {
  root: string
  layers: PackedLayers
}

const DB_NAME = "lcw-eligibility"
const STORE = "layers"
const RECORD_KEY = "tree"

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error("indexedDB open failed"))
  })
}

function run<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  request: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const pending = request(db.transaction(STORE, mode).objectStore(STORE))
    pending.onsuccess = () => resolve(pending.result)
    pending.onerror = () => reject(pending.error ?? new Error("indexedDB request failed"))
  })
}

/** The cached layers for this root, or null when the device has none for it. */
export async function readCachedLayers(root: string): Promise<PackedLayers | null> {
  if (typeof indexedDB === "undefined") return null
  try {
    const db = await openDb()
    try {
      const cached = await run<CachedTree | undefined>(db, "readonly", (store) =>
        store.get(RECORD_KEY),
      )
      return cached?.root === root ? cached.layers : null
    } finally {
      db.close()
    }
  } catch {
    return null
  }
}

export async function cacheLayers(root: string, layers: PackedLayers): Promise<void> {
  if (typeof indexedDB === "undefined") return
  try {
    const db = await openDb()
    try {
      await run(db, "readwrite", (store) =>
        store.put({ root, layers } satisfies CachedTree, RECORD_KEY),
      )
    } finally {
      db.close()
    }
  } catch {
    // Without the cache the next page load hashes the layers again.
  }
}
