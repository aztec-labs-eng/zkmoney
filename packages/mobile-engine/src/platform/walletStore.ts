import { createLogger } from "@aztec-labs/foundation/log"
import { AztecSQLiteOPFSStore } from "@aztec-labs/kv-store/sqlite-opfs"
import { kvBackend, type DatabaseBackend } from "@obsidion/front-core/headless"

export interface WalletStore {
  backend: DatabaseBackend
  close(): Promise<void>
}

/**
 * What the web wallet keeps on disk of each account: its activity and deposits, how far their scans
 * got, and its contact book. It is a labs kv store beside the PXE's data, named by rollup and
 * encrypted as the PXE's is.
 */
export async function openWalletStore(
  rollupAddress: string,
  key?: Uint8Array,
): Promise<WalletStore> {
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
