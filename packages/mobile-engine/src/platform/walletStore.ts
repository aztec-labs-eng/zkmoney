import { createLogger } from "@aztec-labs/foundation/log"
import { AztecSQLiteOPFSStore } from "@aztec-labs/kv-store/sqlite-opfs"
import { kvBackend, memoryBackend, type DatabaseBackend } from "@obsidion/front-core/headless"
import { opfsAvailable } from "./pxeStore"

export interface WalletStore {
  backend: DatabaseBackend
  close(): Promise<void>
}

/**
 * What the web wallet keeps on disk of each account: its activity and deposits, how far their scans
 * got, and its contact book. It is sqlite over OPFS beside the PXE's data, named by rollup and
 * encrypted as the PXE's is, and in memory only where the web view has no OPFS.
 */
export async function openWalletStore(
  rollupAddress: string,
  key?: Uint8Array,
): Promise<WalletStore> {
  if (!(await opfsAvailable())) return { backend: memoryBackend(), close: async () => {} }
  const store = await AztecSQLiteOPFSStore.open(
    createLogger("mobile-engine:wallet:data"),
    `wallet_${rollupAddress}`,
    false,
    `.aztec-kv-wallet-${rollupAddress}`,
    key,
  )
  return {
    backend: kvBackend(store, store.openMap<string, string>("state")),
    close: () => store.close(),
  }
}
