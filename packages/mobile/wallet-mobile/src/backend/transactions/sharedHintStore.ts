/**
 * Module-level singleton for `PendingReceiveHintStore`. The receiver
 * driver writes hints; the poller reads them — both must share one
 * in-memory instance because `RecordStorage.load()` caches and two
 * instances over the same storage key would diverge after the first
 * write. Subsequent calls ignore the `storage` argument.
 */

import {
  PendingReceiveHintStore,
  type IStorageAdapter,
} from "@obsidion/front-core"

let instance: PendingReceiveHintStore | null = null
let loadPromise: Promise<PendingReceiveHintStore> | null = null

export async function getOrCreateHintStore(
  storage: IStorageAdapter,
): Promise<PendingReceiveHintStore> {
  if (instance) return instance
  if (loadPromise) return loadPromise

  loadPromise = (async () => {
    const store = new PendingReceiveHintStore({ storage })
    await store.load()
    instance = store
    return store
  })()

  return loadPromise
}

/** Synchronous accessor; `null` until `getOrCreateHintStore` resolves. */
export function peekHintStore(): PendingReceiveHintStore | null {
  return instance
}

/** Test-only reset. */
export function resetHintStoreForTests(): void {
  instance = null
  loadPromise = null
}
