import { createLogger } from "@aztec-labs/foundation/log"
import { AztecSQLiteOPFSStore } from "@aztec-labs/kv-store/sqlite-opfs"

export interface PxeStore {
  store: AztecSQLiteOPFSStore
}

/**
 * The PXE's data: kv-sqlite through @aztec-foundation/react-native, named by rollup so a new chain
 * opens a new database, and encrypted with `key` when there is one. The store takes the key's
 * buffer, which detaches. A failed open rejects, so the app sees it.
 */
export async function openPxeStore(rollupAddress: string, key?: Uint8Array): Promise<PxeStore> {
  const store = await AztecSQLiteOPFSStore.open(
    createLogger("mobile-engine:pxe:data"),
    `pxe_data_${rollupAddress}`,
    false,
    `.aztec-kv-pxe-${rollupAddress}`,
    key,
  )
  return { store }
}
