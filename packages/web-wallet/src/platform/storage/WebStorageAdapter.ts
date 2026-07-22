import type { IStorageAdapter } from "@obsidion/front-core"

/** `IStorageAdapter` over `localStorage`. Interim backend — OPFS-sqlite lands with the PXE store. */
export class WebStorageAdapter implements IStorageAdapter {
  async getItem(key: string): Promise<string | null> {
    return localStorage.getItem(key)
  }

  async setItem(key: string, value: string): Promise<void> {
    localStorage.setItem(key, value)
  }

  async removeItem(key: string): Promise<void> {
    localStorage.removeItem(key)
  }

  async clear(): Promise<void> {
    localStorage.clear()
  }
}
