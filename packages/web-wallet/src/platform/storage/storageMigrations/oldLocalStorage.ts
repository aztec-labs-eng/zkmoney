/**
 * Storage migration: the wallet state older builds kept in `localStorage`. Remove when no supported
 * build writes wallet keys to `localStorage` outside `DEVICE_KEYS`.
 */
import { DEVICE_KEYS, activeRollup } from "../rollupStorage"

/** Older builds' `rollup.<version>.` partitions. */
const PREFIX = "rollup."
/** Families older builds kept wallet state under, at the top level and in partitions. */
const OLD_WALLET_FAMILIES = ["webwallet.", "obsidion.", "obsidion-google-callback"]
/** An older build's Google sign-in relay, in the active partition: a sign-in may still be live. */
const RELAY_FAMILY = "obsidion-google-callback"

/**
 * Deletes the wallet state older builds kept here, cached master key included: the wallet families
 * at the top level and in every partition (except the active partition's relay entries), their
 * import markers and wagmi's old store; with `names`, only those keys, wherever they sit. Device
 * and third-party keys stay. A key that cannot be removed does not stop the rest; the first failure
 * is thrown once they have been tried.
 */
export function removeOldWalletKeys(names?: readonly string[]): void {
  if (typeof localStorage === "undefined") return
  const store = localStorage
  const relay = `${PREFIX}${activeRollup()}.${RELAY_FAMILY}`
  let failed: { error: unknown } | undefined
  for (const key of Object.keys(store)) {
    if (!isOldWalletKey(key, relay) || (names && !names.includes(nameOf(key)))) continue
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

function isOldWalletKey(key: string, relay: string): boolean {
  if (key.startsWith("zkm_wallet_imported.") || key === "wagmi.store") return true
  if (key.startsWith(relay) || DEVICE_KEYS.has(key)) return false
  return OLD_WALLET_FAMILIES.some((family) => nameOf(key).startsWith(family))
}
