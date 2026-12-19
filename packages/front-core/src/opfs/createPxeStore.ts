import { AztecSQLiteOPFSStore } from "@aztec-labs/kv-store/sqlite-opfs"
import { createLogger } from "@aztec-labs/foundation/log"
import { pxeStoreNames } from "../engine/store/storeNames"
import { openPooledStore } from "./openPooledStore"

/** A separate read-only recovery PXE owns this memory store and closes it through PXE.stop(). */
export function createEphemeralPxeStore() {
  return AztecSQLiteOPFSStore.open(createLogger("front-core:pxe:recovery"), undefined, true)
}

/**
 * Safari Private Browsing rejects `navigator.storage.getDirectory()` (an ephemeral WebKit session
 * has no storage directory), so the OPFS SAH pool cannot open there. Fails closed.
 */
export async function opfsAvailable(): Promise<boolean> {
  if (typeof navigator.storage?.getDirectory !== "function") return false
  if (typeof navigator.locks?.request !== "function") return false
  try {
    await navigator.storage.getDirectory()
    return true
  } catch {
    return false
  }
}

/**
 * The PXE data store: sqlite over OPFS (worker + SAH pool), scoped by rollup
 * address so a chain wipe opens a fresh DB instead of syncing stale state.
 * Replaces the lazy client's default IndexedDB store, whose cursor iteration
 * interleaves awaits and dies with TransactionInactiveError under WASM
 * main-thread load. Without OPFS (Safari Private Browsing) the DB lives in
 * memory for the page's lifetime instead. It is encrypted with `key` when
 * there is one; the store takes the key's buffer, which detaches.
 */
export async function createPxeStore(
  rollupAddress: string,
  digest: string | undefined,
  key?: Uint8Array,
): Promise<AztecSQLiteOPFSStore> {
  const log = createLogger("front-core:pxe:data")
  if (!(await opfsAvailable())) {
    log.warn("OPFS unavailable (private browsing?): PXE store runs in memory and is lost on reload")
    return AztecSQLiteOPFSStore.open(log, undefined, true)
  }
  const { dbName, directory } = pxeStoreNames(rollupAddress, digest)
  return openPooledStore(log, dbName, directory, key)
}
