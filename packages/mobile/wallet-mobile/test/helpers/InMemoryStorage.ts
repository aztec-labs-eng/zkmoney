import type { IStorageAdapter } from "@obsidion/front-core"

export class InMemoryStorage implements IStorageAdapter {
  private store = new Map<string, string>()

  async getItem(key: string): Promise<string | null> {
    return this.store.has(key) ? this.store.get(key)! : null
  }

  async setItem(key: string, value: string): Promise<void> {
    this.store.set(key, value)
  }

  async removeItem(key: string): Promise<void> {
    this.store.delete(key)
  }

  async clear(): Promise<void> {
    this.store.clear()
  }

  // Test-only helpers
  raw(key: string): string | undefined {
    return this.store.get(key)
  }

  keys(): string[] {
    return Array.from(this.store.keys())
  }
}
