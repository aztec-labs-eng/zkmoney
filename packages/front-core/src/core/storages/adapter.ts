export interface IStorageAdapter {
  getItem(key: string): Promise<string | null>
  setItem(key: string, value: string): Promise<void>
  removeItem(key: string): Promise<void>
  clear(): Promise<void>
  /**
   * Observe external writes to `key` (another tab/context). Returns an unsubscribe. Optional: web
   * implements it over the `storage` event; mobile has no cross-context writers and leaves it out.
   */
  subscribe?(key: string, cb: () => void): () => void
}

/**
 * Cross-context write mutex: runs `fn` exclusively against other holders of the same lock. Web
 * supplies a `navigator.locks`-backed implementation; when absent, callers run directly.
 */
export type StorageLock = <T>(fn: () => Promise<T>) => Promise<T>
