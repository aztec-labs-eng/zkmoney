/**
 * Synchronous reads and queued writes in the rollup's wallet database, under the active account's
 * namespace, for the browser-local indexes the pot and group screens read during render (links,
 * groups, the pot draft). Same namespace as `WebStorageAdapter`, resolved per call, so a sign-out
 * or account switch moves every reader at once and an adapter `clear()` wipes these with the rest
 * of the account's state. A leaf on purpose: screens import it without pulling the adapter's
 * front-core dependencies.
 */
import { getActiveStorageId } from "./activeStorage"
import { walletStorage } from "./walletStorage"

/** Every wallet-owned key lives under this prefix. */
export const WEB_STORAGE_PREFIX = "obsidion."

/** `obsidion.<storageId>.<key>`, or `obsidion.<key>` while no account is active. */
export function accountNamespacedKey(key: string): string {
  const id = getActiveStorageId()
  return WEB_STORAGE_PREFIX + (id ? `${id}.` : "") + key
}

export const accountLocalStorage = {
  getItem: (key: string): string | null => walletStorage.getItem(accountNamespacedKey(key)),
  setItem: (key: string, value: string): void =>
    walletStorage.setItem(accountNamespacedKey(key), value),
  removeItem: (key: string): void => walletStorage.removeItem(accountNamespacedKey(key)),
}
