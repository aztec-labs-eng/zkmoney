import type { SipaProcessingSource } from "../core/services/bridge/BridgeActivityFeed"
import type { SipaProcessingState } from "../core/services/deposits/sipaProcessing"
import type { SIPADepositRecord } from "../core/services/deposits/SIPADepositStore"
import { memoryStore, derived, type ReadonlyStore } from "./store"

/** The read surface of a `RecordStorage`-backed store not yet moved onto a persistent store. */
export interface RecordSource<T> {
  load(): Promise<void>
  list(): T[]
  onListChanged(listener: (records: T[]) => void): () => void
}

export interface Loaded<T> {
  records: readonly T[]
  /** The first load settled, so an empty list is known to be empty. A failed load counts. */
  hydrated: boolean
}

/** A record source as a store: it mirrors the list from now on and starts the source's load. */
export function legacyRecords<T>(source: RecordSource<T>): ReadonlyStore<Loaded<T>> {
  const store = memoryStore<Loaded<T>>({ records: source.list(), hydrated: false })
  source.onListChanged((records) => store.update((s) => ({ ...s, records })))
  const hydrate = () => store.set({ records: source.list(), hydrated: true })
  void source.load().then(hydrate, hydrate)
  return store.readonly
}

/**
 * A source that only says "changed", as a count. Each subscribe counts once more, so a change made
 * while nothing watched, or between a first read and the subscribe, is read then.
 */
export function changesOf(watch: (onChange: () => void) => () => void): ReadonlyStore<number> {
  const count = memoryStore(0)
  const bump = () => count.update((n) => n + 1)
  return {
    get: count.get,
    subscribe(listener) {
      const off = count.subscribe(listener)
      const stop = watch(bump)
      bump()
      return () => {
        stop()
        off()
      }
    },
  }
}

/**
 * Why each deposit waiting for its sweep waits, by lowercase address. `source` is asked on every
 * read and subscribe, so one that appears after the first read is used from then on.
 */
export function processingStates(
  deposits: ReadonlyStore<Loaded<SIPADepositRecord>>,
  source: () => SipaProcessingSource | undefined,
): ReadonlyStore<ReadonlyMap<string, SipaProcessingState>> {
  const none = () => {}
  return derived(
    [deposits, changesOf((onChange) => source()?.subscribe(onChange) ?? none)] as const,
    ({ records }) => {
      const observer = source()
      const states = new Map<string, SipaProcessingState>()
      for (const { sipaAddress } of records) {
        const state = observer?.stateFor(sipaAddress)
        if (state) states.set(sipaAddress.toLowerCase(), state)
      }
      return states
    },
  )
}
