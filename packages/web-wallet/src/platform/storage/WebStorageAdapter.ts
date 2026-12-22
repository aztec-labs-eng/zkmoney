import type { IStorageAdapter } from "@obsidion/front-core"
import { OPERATIONS_STORAGE_KEY } from "@obsidion/front-core"
import { CONFIG_STORAGE_KEY_PREFIX } from "@obsidion/core/constants"
import { DEVICE_KEYS } from "./deviceKeys"
import { PASSKEY_IDENTITY_MAP_KEY, WEB_STORAGE_PREFIX } from "./storageKeys"
import { loadFromOtherDatabases, walletStorage } from "./walletStorage"

export { PASSKEY_IDENTITY_MAP_KEY, WEB_STORAGE_PREFIX }

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const GLOBAL_KEYS = new Set([PASSKEY_IDENTITY_MAP_KEY, OPERATIONS_STORAGE_KEY])
const isGlobal = (key: string) => GLOBAL_KEYS.has(key) || key.startsWith(CONFIG_STORAGE_KEY_PREFIX)

export const adapterAccount = (): string | null => walletStorage.getCommitted(DEVICE_KEYS.storageId)

export class WebStorageAdapter implements IStorageAdapter {
  private scoped(key: string): string {
    const id = isGlobal(key) ? null : adapterAccount()
    return WEB_STORAGE_PREFIX + (id ? `${id}.` : "") + key
  }

  async getItem(key: string): Promise<string | null> {
    return walletStorage.getItem(this.scoped(key))
  }

  async setItem(key: string, value: string): Promise<void> {
    await walletStorage.commitItem(this.scoped(key), value)
  }

  async removeItem(key: string): Promise<void> {
    await walletStorage.commitRemove(this.scoped(key))
  }

  readOtherDatabases<T>(
    read: (db: {
      version: string
      get(key: string): string | undefined
      keys(prefix: string): string[]
    }) => T,
  ): Promise<T[]> {
    return loadFromOtherDatabases(
      ({ version, state }) =>
        read({
          version,
          get: (key) => state.get(this.scoped(key)),
          keys: (prefix) => {
            const scoped = this.scoped(prefix)
            const base = scoped.length - prefix.length
            return [...state.keys()].filter((k) => k.startsWith(scoped)).map((k) => k.slice(base))
          },
        }),
      { strict: true },
    )
  }
}

export async function holdsAccountRecords(storageId: string): Promise<boolean> {
  const prefix = `${WEB_STORAGE_PREFIX}${storageId}.`
  if (walletStorage.keys().some((key) => key.startsWith(prefix))) return true
  return (await walletStorage.rangeQueued(`${prefix}acct/`, { limit: 1 })).length > 0
}

export const webStorage: Readonly<WebStorageAdapter> = new WebStorageAdapter()
