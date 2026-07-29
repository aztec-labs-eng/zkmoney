import { AztecSQLiteOPFSStore } from "@aztec/kv-store/sqlite-opfs"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { createLogger } from "@aztec/foundation/log"

/**
 * The PXE data store: sqlite over OPFS (worker + SAH pool), scoped by rollup
 * address so a chain wipe opens a fresh DB instead of syncing stale state —
 * the same `pxe_data_<rollup>` convention as upstream `@aztec/wallets`'
 * BrowserEmbeddedWallet. Replaces the lazy client's default IndexedDB store,
 * whose cursor iteration interleaves awaits and dies with
 * TransactionInactiveError under WASM main-thread load.
 *
 * An unreachable node rejects (after the client's built-in retries) and
 * surfaces as a boot error with a retry — there is no unscoped fallback, so
 * no orphan store is ever created.
 */
export async function createPxeStore(nodeUrl: string): Promise<AztecSQLiteOPFSStore> {
  const { rollupAddress } = await createAztecNodeClient(nodeUrl).getL1ContractAddresses()
  const rollup = rollupAddress.toString()
  const log = createLogger("web-wallet:pxe:data")
  return AztecSQLiteOPFSStore.open(log, `pxe_data_${rollup}`, false, `.aztec-kv-pxe-${rollup}`)
}
