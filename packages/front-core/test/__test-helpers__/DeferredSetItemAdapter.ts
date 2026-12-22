import type { IStorageAdapter } from "../../src/core/storages/adapter"

interface Pending {
  key: string
  value: string
  resolve: () => void
  reject: (err: Error) => void
}

export class DeferredSetItemAdapter implements IStorageAdapter {
  private data = new Map<string, string>()
  private pending: Pending[] = []

  get pendingSetItems(): ReadonlyArray<{ key: string; value: string }> {
    return this.pending.map((p) => ({ key: p.key, value: p.value }))
  }

  async getItem(key: string): Promise<string | null> {
    return this.data.get(key) ?? null
  }

  setItem(key: string, value: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.pending.push({
        key,
        value,
        resolve: () => {
          this.data.set(key, value)
          resolve()
        },
        reject,
      })
    })
  }

  async removeItem(key: string): Promise<void> {
    this.data.delete(key)
  }

  flushOne(): boolean {
    const next = this.pending.shift()
    if (!next) return false
    next.resolve()
    return true
  }

  failOne(err: Error): boolean {
    const next = this.pending.shift()
    if (!next) return false
    next.reject(err)
    return true
  }
}
