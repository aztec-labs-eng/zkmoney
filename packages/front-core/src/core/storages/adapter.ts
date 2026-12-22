export interface IStorageAdapter {
  getItem(key: string): Promise<string | null>
  setItem(key: string, value: string): Promise<void>
  removeItem(key: string): Promise<void>
}

export type StorageLock = <T>(fn: () => Promise<T>) => Promise<T>
