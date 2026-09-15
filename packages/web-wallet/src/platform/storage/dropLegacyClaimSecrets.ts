/**
 * Strips a paylink claim secret from stored claim rows, across every account in this browser.
 *
 * A claim row that carries one is claimable by anything that can read this storage, and the rows
 * outlive the attempt that made them. Keys are scoped per account and signing out keeps the other
 * accounts' histories, so this walks the keys itself instead of going through the adapter, which
 * only ever reaches the account that is open.
 *
 * Narrow on purpose: one field, only the stores that have it, anything unparseable left alone, and
 * never a reason for the app not to start.
 */
import { TRANSACTIONS_STORAGE_KEY } from "@obsidion/front-core"
import { WEB_STORAGE_PREFIX } from "./WebStorageAdapter"

const LEGACY_FIELD = "claimLinkSecret"

/** Call once this tab owns the wallet — a write here races any other tab still holding it. */
export function dropLegacyClaimSecrets(): void {
  let store: Storage
  try {
    store = localStorage
  } catch {
    return
  }
  for (const key of transactionKeys(store)) {
    try {
      const raw = store.getItem(key)
      if (!raw || !raw.includes(LEGACY_FIELD)) continue
      const rows: unknown = JSON.parse(raw)
      if (!Array.isArray(rows)) continue
      let found = false
      for (const row of rows) {
        if (row && typeof row === "object" && LEGACY_FIELD in row) {
          delete (row as Record<string, unknown>)[LEGACY_FIELD]
          found = true
        }
      }
      if (found) store.setItem(key, JSON.stringify(rows))
    } catch (e) {
      console.warn(`[storage] could not clean ${key}:`, e)
    }
  }
}

/** Every account's transaction list, whatever account is active. */
function transactionKeys(store: Storage): string[] {
  const keys: string[] = []
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i)
    if (key?.startsWith(WEB_STORAGE_PREFIX) && key.endsWith(TRANSACTIONS_STORAGE_KEY)) {
      keys.push(key)
    }
  }
  return keys
}
