import type { AztecSQLiteOPFSStore } from "@aztec-labs/kv-store/sqlite-opfs"
import { createPxeStore, opfsAvailable } from "@obsidion/front-core/opfs"

export { opfsAvailable }

export interface PxeStore {
  store: AztecSQLiteOPFSStore
  kind: "opfs" | "memory"
}

/**
 * The PXE's data, opened by front-core under the web's names and encrypted with `key` when there is
 * one. The store takes the key's buffer, which detaches. It is in memory only where the web view has
 * no OPFS. A failed open rejects, so the app sees it.
 */
export async function openPxeStore(rollupAddress: string, key?: Uint8Array): Promise<PxeStore> {
  const kind = (await opfsAvailable()) ? "opfs" : "memory"
  return { store: await createPxeStore(rollupAddress, undefined, key), kind }
}
