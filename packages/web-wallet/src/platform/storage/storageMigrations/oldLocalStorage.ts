/**
 * Storage migration: the wallet state older builds kept in `localStorage`. Remove when no supported
 * build writes wallet keys to `localStorage` outside `DEVICE_STORAGE_KEYS`.
 */
import { DEVICE_KEYS, PREF_KEYS } from "../deviceKeys"
import { DEVICE_STORAGE_KEYS } from "../rollupStorage"

/** Older builds' `rollup.<version>.` partitions. */
const PREFIX = "rollup."
/**
 * Families older builds kept wallet state under, at the top level and in partitions. The last is
 * their Google sign-in relay, which no build reads now.
 */
const OLD_WALLET_FAMILIES = ["webwallet.", "obsidion.", "obsidion-google-callback"]
/** This build's keys, and the older builds' keys that device state's load still carries. */
const KEPT: ReadonlySet<string> = new Set([
  ...DEVICE_STORAGE_KEYS,
  ...Object.values(PREF_KEYS),
  DEVICE_KEYS.unresolvedPayments,
])

/**
 * Deletes the wallet state older builds kept here, cached master key included: the wallet families
 * at the top level and in every partition, their import markers and wagmi's old store; with
 * `names`, only those keys, wherever they sit. Device and third-party keys stay. A key that cannot be removed does not stop the rest; the first failure
 * is thrown once they have been tried.
 */
export function removeOldWalletKeys(names?: readonly string[]): void {
  if (typeof localStorage === "undefined") return
  const store = localStorage
  let failed: { error: unknown } | undefined
  for (const key of Object.keys(store)) {
    if (!isOldWalletKey(key) || (names && !names.includes(nameOf(key)))) continue
    try {
      store.removeItem(key)
    } catch (error) {
      failed ??= { error }
    }
  }
  if (failed) throw failed.error
}

/** A key's name without its `rollup.<version>.` prefix. */
const nameOf = (key: string) =>
  key.startsWith(PREFIX) ? key.slice(key.indexOf(".", PREFIX.length) + 1) : key

function isOldWalletKey(key: string): boolean {
  if (key.startsWith("zkm_wallet_imported.") || key === "wagmi.store") return true
  if (KEPT.has(key)) return false
  return OLD_WALLET_FAMILIES.some((family) => nameOf(key).startsWith(family))
}
