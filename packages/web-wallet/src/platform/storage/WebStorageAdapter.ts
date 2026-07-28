import type { IStorageAdapter } from "@obsidion/front-core"

/**
 * Every adapter key lives under this prefix so `clear()` can wipe front-core's
 * state without touching keys other modules own directly (the claimed
 * identity, the FPC tx-index — `localStorage.clear()` here would hand the FPC
 * a reused nullifier index).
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
}
