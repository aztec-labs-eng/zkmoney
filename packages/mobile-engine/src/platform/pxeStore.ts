import { createLogger } from "@aztec-labs/foundation/log"
import { AztecSQLiteOPFSStore } from "@aztec-labs/kv-store/sqlite-opfs"

export interface PxeStore {
  store: AztecSQLiteOPFSStore
  kind: "opfs" | "memory"
}

export async function opfsAvailable(): Promise<boolean> {
  // In the app's own JavaScript the store is kv-sqlite, through @aztec-foundation/react-native.
  if ("__aztecReactNative" in globalThis) return true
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
 * The PXE's data: sqlite over OPFS, named by rollup so a new chain opens a new database, and
 * encrypted with `key` when there is one. The store takes the key's buffer, which detaches. It is
 * in memory only where the web view has no OPFS. A failed open rejects, so the app sees it.
 */
export async function openPxeStore(rollupAddress: string, key?: Uint8Array): Promise<PxeStore> {
  const log = createLogger("mobile-engine:pxe:data")
  if (!(await opfsAvailable())) {
    log.warn("no OPFS: the PXE's data is in memory and lost when the page closes")
    return { store: await AztecSQLiteOPFSStore.open(log, undefined, true), kind: "memory" }
  }
  const store = await AztecSQLiteOPFSStore.open(
    log,
    `pxe_data_${rollupAddress}`,
    false,
    `.aztec-kv-pxe-${rollupAddress}`,
    key,
  )
  return { store, kind: "opfs" }
}
