import { createLogger } from "@aztec-labs/foundation/log"
import { deleteStore, listStores, SqliteEncryptionError } from "@aztec-labs/kv-store/sqlite-opfs"
import { bestEffort } from "@obsidion/core/errors"
import type { StoreKey } from "./host"
import { opfsAvailable, openPxeStore, type PxeStore } from "./pxeStore"
import { openWalletStore, type WalletStore } from "./walletStore"

const log = createLogger("mobile-engine:stores")

/** The two databases the page keeps of a rollup: the PXE's data and the wallet's. */
export interface PageStores {
  pxe: PxeStore
  saved: WalletStore
}

/**
 * Opens the PXE's store and the wallet's, each encrypted with its own copy of `key` when there is
 * one, then zeroes `key`, as the store library does with each copy. When either store does not
 * open with the key, as after a restore onto another phone, the page deletes all its data and opens
 * both again, empty: the PXE syncs again from the chain, and only what the user added by hand is
 * lost.
 */
export async function openPageStores(rollupAddress: string, key?: Uint8Array): Promise<PageStores> {
  try {
    return await openBoth(rollupAddress, key)
  } catch (e) {
    if (!(e instanceof SqliteEncryptionError && e.code === "decrypt_failed")) throw e
    log.warn("the page's stores do not open with the app's key: deleting them to sync again")
    await deleteData()
    return await openBoth(rollupAddress, key)
  } finally {
    key?.fill(0)
  }
}

/**
 * Opens the two stores at once. Each runs SQLite in a worker of its own, in a directory of its own,
 * so neither waits for the other, and the slow part of an open, the worker compiling SQLite and
 * taking its files, runs on two cores.
 */
async function openBoth(rollupAddress: string, key?: Uint8Array): Promise<PageStores> {
  const [pxe, saved] = await Promise.allSettled([
    openPxeStore(rollupAddress, key && new Uint8Array(key)),
    openWalletStore(rollupAddress, key && new Uint8Array(key)),
  ])
  if (pxe.status === "fulfilled" && saved.status === "fulfilled")
    return { pxe: pxe.value, saved: saved.value }
  // A store holds its files until it closes, and the delete and the next open need them.
  if (pxe.status === "fulfilled") await bestEffort("unknown", pxe.value.store.close())
  if (saved.status === "fulfilled") await bestEffort("unknown", saved.value.close())
  throw pxe.status === "rejected" ? pxe.reason : (saved as PromiseRejectedResult).reason
}

/**
 * Has the app forget the key the page's data was encrypted with, then deletes the data. Either step
 * alone leaves nothing anyone can read: what a failed or interrupted delete leaves is ciphertext,
 * which the next boot deletes, since the app's new key does not open it. So this rejects only when
 * the data may still be read: the delete failed and the key stayed. An open store holds its files,
 * so the delete rejects until the wallet that uses one has stopped.
 */
export async function removePageData(storeKey?: StoreKey): Promise<void> {
  let forgotten = false
  if (storeKey)
    try {
      await storeKey.forget()
      forgotten = true
    } catch (e) {
      log.warn(`the app could not forget the store key: ${String(e)}`)
    }
  try {
    await deleteData()
  } catch (e) {
    if (!forgotten) throw e
    log.warn(`the page's data stayed, as ciphertext the next boot deletes: ${String(e)}`)
  }
}

/**
 * The PXE's store and the wallet's of every rollup the page ever synced, and anything else left in
 * its OPFS, such as a pool the store library set aside.
 */
async function deleteData(): Promise<void> {
  if (!(await opfsAvailable())) return
  for (const name of await listStores()) await deleteStore(name)
  const root = await navigator.storage.getDirectory()
  // The page's OPFS holds nothing but the PXE's data and the wallet's.
  for await (const name of root.keys()) await root.removeEntry(name, { recursive: true })
}
