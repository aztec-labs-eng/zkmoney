import { createLogger } from "@aztec-labs/foundation/log"
import { AztecSQLiteOPFSStore } from "@aztec-labs/kv-store/sqlite-opfs"

export interface PxeStore {
  store: AztecSQLiteOPFSStore
  kind: "opfs" | "memory"
}

async function opfsAvailable(): Promise<boolean> {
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
 * The PXE's data: sqlite over OPFS, named by rollup so a new chain opens a new database. It is in
 * memory only where the web view has no OPFS. A failed open rejects, so the app sees it.
 */
export async function openPxeStore(rollupAddress: string): Promise<PxeStore> {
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
  )
  return { store, kind: "opfs" }
}
