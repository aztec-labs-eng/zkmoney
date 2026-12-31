import type { EngineStore } from "./engineClient.ts"

/** A Store a test sets, as the client's are. */
export function held<T>(value: T) {
  const listeners = new Set<() => void>()
  const store: EngineStore<T> & { set(next: T): void } = {
    get: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    set(next) {
      value = next
      for (const listener of listeners) listener()
    },
  }
  return store
}
