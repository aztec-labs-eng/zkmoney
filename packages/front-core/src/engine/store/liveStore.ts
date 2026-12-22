import { memoryStore, type ReadonlyStore, type Store } from "./store"

export function liveStore<T>(
  initial: T,
  { whileSubscribed }: { whileSubscribed: (set: (next: T) => void) => () => void },
): ReadonlyStore<T> {
  return subscribedStore(initial, whileSubscribed).readonly
}

export function subscribedStore<T>(
  initial: T,
  whileSubscribed: (set: (next: T) => void) => () => void,
): Store<T> {
  const store = memoryStore(initial)
  let subscribers = 0
  let teardown = () => {}
  const readonly: ReadonlyStore<T> = {
    get: store.get,
    subscribe(listener) {
      const off = store.subscribe(listener)
      if (subscribers++ === 0) teardown = whileSubscribed(store.set)
      let done = false
      return () => {
        if (done) return
        done = true
        off()
        if (--subscribers === 0) teardown()
      }
    },
  }
  return { ...readonly, set: store.set, update: store.update, readonly }
}
