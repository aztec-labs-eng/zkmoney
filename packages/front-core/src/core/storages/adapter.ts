export interface IStorageAdapter {
  getItem(key: string): Promise<string | null>
  setItem(key: string, value: string): Promise<void>
  removeItem(key: string): Promise<void>
  clear(): Promise<void>
  /** Optional: notify when ANOTHER context writes a key with this prefix. Returns unwatch. */
  watch?(prefix: string, onChange: (key: string) => void): () => void
}
