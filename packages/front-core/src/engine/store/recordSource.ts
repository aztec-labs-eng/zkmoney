import { bestEffort } from "@obsidion/core/errors"
import { memoryStore, type ReadonlyStore } from "./store"

export interface RecordSource<T> {
  load(): Promise<void>
  isLoaded(): boolean
  list(): T[]
  onListChanged(listener: (records: T[]) => void): () => void
}

export interface Loaded<T> {
  records: readonly T[]
  hydrated: boolean
  failed?: boolean
}

export function legacyRecords<T>(source: RecordSource<T>): ReadonlyStore<Loaded<T>> {
  const store = memoryStore<Loaded<T>>({ records: source.list(), hydrated: false, failed: false })
  source.onListChanged((records) =>
    store.update((s) => ({ ...s, records, failed: !source.isLoaded() })),
  )
  const hydrate = () =>
    store.set({ records: source.list(), hydrated: true, failed: !source.isLoaded() })
  void bestEffort("storage.unavailable", source.load()).then(hydrate)
  return store.readonly
}
