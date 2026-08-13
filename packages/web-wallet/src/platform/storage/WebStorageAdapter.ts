import type { IStorageAdapter } from "@obsidion/front-core"

/**
 * Every adapter key lives under this prefix so `clear()` can wipe front-core's
 * state without touching keys other modules own directly (the claimed
 * identity, the passkey breadcrumbs).
 */
export const WEB_STORAGE_PREFIX = "obsidion."

/** `IStorageAdapter` over `localStorage`, namespaced under {@link WEB_STORAGE_PREFIX}. */
export class WebStorageAdapter implements IStorageAdapter {
  async getItem(key: string): Promise<string | null> {
    return localStorage.getItem(WEB_STORAGE_PREFIX + key)
  }

  async setItem(key: string, value: string): Promise<void> {
    localStorage.setItem(WEB_STORAGE_PREFIX + key, value)
  }

  async removeItem(key: string): Promise<void> {
    localStorage.removeItem(WEB_STORAGE_PREFIX + key)
  }

  async clear(): Promise<void> {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(WEB_STORAGE_PREFIX)) localStorage.removeItem(key)
    }
  }

  /**
   * Notify when ANOTHER tab writes a key with this prefix. The browser storage
   * event only fires in tabs that did not do the write, so there is no echo.
   * The callback receives the adapter-level key (namespace prefix stripped).
   */
  watch(prefix: string, onChange: (key: string) => void): () => void {
    const listener = (event: StorageEvent) => {
      if (!event.key?.startsWith(WEB_STORAGE_PREFIX + prefix)) return
      onChange(event.key.slice(WEB_STORAGE_PREFIX.length))
    }
    window.addEventListener("storage", listener)
    return () => window.removeEventListener("storage", listener)
  }

  /**
   * Fires `cb` when another tab writes this key (the `storage` event only fires cross-document).
   * A null event key is a full localStorage clear — that touches every key, so notify too.
   */
  subscribe(key: string, cb: () => void): () => void {
    const prefixed = WEB_STORAGE_PREFIX + key
    const handler = (event: StorageEvent) => {
      if (event.key === null || event.key === prefixed) cb()
    }
    window.addEventListener("storage", handler)
    return () => window.removeEventListener("storage", handler)
  }
}

/** The app-wide adapter instance — one set of storage-event listeners, no per-call allocation. */
export const webStorage = new WebStorageAdapter()
