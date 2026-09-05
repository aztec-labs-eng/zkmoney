import type { IStorageAdapter } from "@obsidion/front-core"
import { NETWORK_STORAGE_KEY } from "@obsidion/front-core"
import { CONFIG_STORAGE_KEY_PREFIX } from "@obsidion/core/constants"
import { boundSession } from "./activeStorage"

/**
 * Every adapter key lives under this prefix so `clear()` can wipe front-core's
 * state without touching keys other modules own directly (the claimed
 * identity, the passkey breadcrumbs, the active storage id).
 */
export const WEB_STORAGE_PREFIX = "obsidion."
export const PASSKEY_IDENTITY_MAP_KEY = "obsidion_web_passkey_identity_map"

/**
 * Per-device keys: written before any account exists (the consent prompt answers on the claim
 * page), shared by every account on this browser.
 */
const GLOBAL_KEYS = new Set([PASSKEY_IDENTITY_MAP_KEY, NETWORK_STORAGE_KEY])
const isGlobal = (key: string) => GLOBAL_KEYS.has(key) || key.startsWith(CONFIG_STORAGE_KEY_PREFIX)

/**
 * `IStorageAdapter` over `localStorage`. Account-scoped keys live under
 * `obsidion.<storageId>.`, so several accounts on one browser keep separate
 * contacts, history and stores; {@link GLOBAL_KEYS} stay under `obsidion.`.
 * The namespace is the tab's bound session (`activeStorage.ts`), read per call so a same-tab
 * commit or sign-out moves every instance at once and another tab's pointer change moves none.
 */
export class WebStorageAdapter implements IStorageAdapter {
  private scoped(key: string): string {
    const id = isGlobal(key) ? null : boundSession()?.storageId
    return WEB_STORAGE_PREFIX + (id ? `${id}.` : "") + key
  }

  async getItem(key: string): Promise<string | null> {
    return localStorage.getItem(this.scoped(key))
  }

  async setItem(key: string, value: string): Promise<void> {
    localStorage.setItem(this.scoped(key), value)
  }

  async removeItem(key: string): Promise<void> {
    localStorage.removeItem(this.scoped(key))
  }

  /** Wipes the bound account's namespace, not other accounts' or the global keys. No-op without an account. */
  async clear(): Promise<void> {
    const id = boundSession()?.storageId
    if (!id) return
    const prefix = `${WEB_STORAGE_PREFIX}${id}.`
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix)) localStorage.removeItem(key)
    }
  }

  /** Wipes every account's namespace on this browser; the global keys stay. */
  clearAllNamespaces(): void {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(WEB_STORAGE_PREFIX)) continue
      const rest = key.slice(WEB_STORAGE_PREFIX.length)
      if (isGlobal(rest)) continue
      if (rest.includes(".")) localStorage.removeItem(key)
    }
  }

  /**
   * Notify when ANOTHER tab writes a key with this prefix. The browser storage
   * event only fires in tabs that did not do the write, so there is no echo.
   * The callback receives the adapter-level key (namespace prefix stripped).
   */
  watch(prefix: string, onChange: (key: string) => void): () => void {
    const listener = (event: StorageEvent) => {
      const scoped = this.scoped(prefix)
      if (!event.key?.startsWith(scoped)) return
      onChange(prefix + event.key.slice(scoped.length))
    }
    window.addEventListener("storage", listener)
    return () => window.removeEventListener("storage", listener)
  }

  /**
   * Fires `cb` when another tab writes this key (the `storage` event only fires cross-document).
   * A null event key is a full localStorage clear — that touches every key, so notify too.
   */
  subscribe(key: string, cb: () => void): () => void {
    const prefixed = this.scoped(key)
    const handler = (event: StorageEvent) => {
      if (event.key === null || event.key === prefixed) cb()
    }
    window.addEventListener("storage", handler)
    return () => window.removeEventListener("storage", handler)
  }
}

/** The app-wide adapter instance — one set of storage-event listeners, no per-call allocation. */
export const webStorage = new WebStorageAdapter()
