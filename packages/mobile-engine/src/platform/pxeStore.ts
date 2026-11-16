import { createLogger } from "@aztec-labs/foundation/log"
import { AztecSQLiteOPFSStore, deleteStore, listStores } from "@aztec-labs/kv-store/sqlite-opfs"

export interface PxeStore {
  store: AztecSQLiteOPFSStore
  kind: "opfs" | "memory"
}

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

/**
 * Deletes everything the page keeps on disk: the PXE's store and the contact book of every rollup
 * it ever synced, and anything else left in its OPFS, such as a pool the store library set aside.
 * An open store holds its files, so it rejects until the wallet that uses one has stopped.
 */
export async function removePageData(): Promise<void> {
  if (!(await opfsAvailable())) return
  for (const name of await listStores()) await deleteStore(name)
  const root = await navigator.storage.getDirectory()
  // The page's OPFS holds nothing but the PXE's data and the contact book.
  for await (const name of root.keys()) await root.removeEntry(name, { recursive: true })
}
