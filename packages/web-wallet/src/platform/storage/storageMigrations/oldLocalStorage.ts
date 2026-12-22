/**
 * Storage migration: the wallet state older builds kept in `localStorage`. Remove when no supported
 * build writes wallet keys to `localStorage` outside `DEVICE_STORAGE_KEYS`.
 */
import { DEVICE_KEYS, PREF_KEYS } from "../deviceKeys"
import { DEVICE_STORAGE_KEYS } from "../rollupStorage"

const PREFIX = "rollup."
const OLD_WALLET_FAMILIES = ["webwallet.", "obsidion.", "obsidion-google-callback"]
const KEPT: ReadonlySet<string> = new Set([
  ...DEVICE_STORAGE_KEYS,
  ...Object.values(PREF_KEYS),
  DEVICE_KEYS.unresolvedPayments,
])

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

const nameOf = (key: string) =>
  key.startsWith(PREFIX) ? key.slice(key.indexOf(".", PREFIX.length) + 1) : key

function isOldWalletKey(key: string): boolean {
  if (key.startsWith("zkm_wallet_imported.") || key === "wagmi.store") return true
  if (KEPT.has(key)) return false
  return OLD_WALLET_FAMILIES.some((family) => nameOf(key).startsWith(family))
}
