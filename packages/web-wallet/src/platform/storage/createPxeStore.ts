import { AztecSQLiteOPFSStore } from "@aztec-labs/kv-store/sqlite-opfs"
import type { AztecAsyncKVStore } from "@aztec-labs/kv-store"
import { KeyStore } from "@aztec-labs/key-store"
import { createLogger } from "@aztec-labs/foundation/log"
import { openPooledStore } from "./openPooledStore"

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
 * The store's OPFS names: `pxe_data_<rollup>` as upstream `@aztec-labs/wallets`' BrowserEmbeddedWallet
 * names it, plus `_<digest>` of the node endpoint when the node is not the default, so a custom
 * node never writes into the default node's store. `digest` is required, `undefined` for the default
 * node, so a caller cannot drop it by omission.
 */
export function pxeStoreNames(rollupAddress: string, digest: string | undefined) {
  const scope = digest === undefined ? rollupAddress : `${rollupAddress}_${digest}`
  return { dbName: `pxe_data_${scope}`, directory: `.aztec-kv-pxe-${scope}` }
}

/**
 * Empties `store` unless every account in its keystore shares `owner`'s keys (a rotated wallet keeps
 * its previous account). The PXE treats a send to any account whose keys it holds as a self-send and
 * tags it without a handshake, so a recipient PXE that never held the sender's keys misses the note.
 */
export async function keepOnlyOwnerKeys(
  store: AztecAsyncKVStore,
  owner: string | undefined,
): Promise<boolean> {
  const keys = new KeyStore(store)
  const accounts = await keys.getAccounts()
  if (accounts.length === 0) return false
  const own = accounts.find((a) => a.toString() === owner)
  if (own) {
    const ownKey = await keys.getMasterIncomingViewingPublicKey(own)
    const all = await Promise.all(accounts.map((a) => keys.getMasterIncomingViewingPublicKey(a)))
    if (all.every((k) => k.equals(ownKey))) return false
  }
  await store.clear()
  return true
}

/**
 * The PXE data store: sqlite over OPFS (worker + SAH pool), scoped by rollup
 * address so a chain wipe opens a fresh DB instead of syncing stale state.
 * Replaces the lazy client's default IndexedDB store, whose cursor iteration
 * interleaves awaits and dies with TransactionInactiveError under WASM
 * main-thread load. Without OPFS (Safari Private Browsing) the DB lives in
 * memory for the page's lifetime instead. It holds `owner`'s keys only, or none
 * when no account is signed in (see {@link keepOnlyOwnerKeys}).
 */
export async function createPxeStore(
  rollupAddress: string,
  digest: string | undefined,
  owner: string | undefined,
): Promise<AztecSQLiteOPFSStore> {
  const log = createLogger("web-wallet:pxe:data")
  if (!(await opfsAvailable())) {
    log.warn("OPFS unavailable (private browsing?): PXE store runs in memory and is lost on reload")
    return AztecSQLiteOPFSStore.open(log, undefined, true)
  }
  const { dbName, directory } = pxeStoreNames(rollupAddress, digest)
  const store = await openPooledStore(log, dbName, directory)
  try {
    if (await keepOnlyOwnerKeys(store, owner)) log.warn("PXE store held another account: cleared")
  } catch (e) {
    await store.close()
    throw e
  }
  return store
}
