import { memoryStore, type ReadonlyStore } from "./store"

export interface StoreSource<T> {
  read(): T | Promise<T>
  subscribe(onChange: () => void): () => void
}

export interface Sourced<T> {
  loaded: boolean
  value: T
}

const surface = (err: unknown) =>
  queueMicrotask(() => {
    throw err
  })

export function legacyStore<T>(source: StoreSource<T>, initial: T): ReadonlyStore<Sourced<T>> {
  const state = memoryStore<Sourced<T>>({ loaded: false, value: initial })
  let watchers = 0
  let reads = 0
  let unwatch = () => {}
  const read = () => {
    const seq = ++reads
    const land = (value: T) => {
      if (seq === reads) state.set({ loaded: true, value })
    }
    try {
      const result = source.read()
      if (result instanceof Promise) result.then(land, surface)
      else land(result)
    } catch (err) {
      surface(err)
    }
  }
  return {
    get: state.get,
    // eslint-disable-next-line local/listener-set -- ZKM-1625
    subscribe(listener) {
      const off = state.subscribe(listener)
      if (watchers++ === 0) {
        unwatch = source.subscribe(read)
        read()
      }
      let done = false
      return () => {
        if (done) return
        done = true
        off()
        if (--watchers === 0) unwatch()
      }
    },
  }
}
