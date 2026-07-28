import { AztecSQLiteOPFSStore } from "@aztec/kv-store/sqlite-opfs"
import { createLogger } from "@aztec/foundation/log"
import { EthAddress } from "@aztec/foundation/eth-address"

/**
 * The PXE data store: sqlite over OPFS (worker + SAH pool), rollup-scoped so a
 * chain wipe auto-resets it. Replaces the lazy client's default IndexedDB
 * store, whose cursor iteration interleaves awaits and dies with
 * TransactionInactiveError under WASM main-thread load — corrupting account
 * registration and wrecking the PXE sync (docs/11 §3).
 *
 * Scoping is the store name + pool directory (`pxe_data_<rollup>`): a fresh
 * rollup opens a different DB, leaving the stale one untouched. Matches the
 * aztec-kit EmbeddedWallet convention.
 */
export async function createPxeStore(nodeUrl: string): Promise<AztecSQLiteOPFSStore> {
  let rollup = "unscoped"
  try {
    const res = await fetch(nodeUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "node_getNodeInfo", params: [], id: 1 }),
    })
    const raw = (await res.json())?.result?.l1ContractAddresses?.rollupAddress
    if (raw) rollup = EthAddress.fromString(raw).toString()
  } catch {
    // No node yet — open unscoped; the store re-scopes on the first scoped open.
  }
  const log = createLogger("web-wallet:pxe:data")
  return AztecSQLiteOPFSStore.open(log, `pxe_data_${rollup}`, false, `.aztec-kv-pxe-${rollup}`)
}
