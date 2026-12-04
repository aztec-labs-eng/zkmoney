import { bestEffort } from "@obsidion/core/errors"
import { memoryStore, type ReadonlyStore } from "./store"

/** The read surface of a `RecordStorage`-backed store not yet moved onto a persistent store. */
export interface RecordSource<T> {
  load(): Promise<void>
  /** Whether a read of storage has landed: false while a source that retries its loads can't read. */
  isLoaded(): boolean
  list(): T[]
  onListChanged(listener: (records: T[]) => void): () => void
}

export interface Loaded<T> {
  records: readonly T[]
  /** The first load settled, so an empty list is known to be empty. A failed load counts. */
  hydrated: boolean
  /** The last load didn't read storage, so `records` may miss saved ones. A later load clears it. */
  failed?: boolean
}

/** A record source as a store: it mirrors the list from now on and starts the source's load. */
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
