import { memoryStore, type ReadonlyStore, type ResourceState } from "@obsidion/front-core"

/**
 * A read of what is being typed, as a store. It starts `ms` after its first reader subscribes; the
 * last reader's leave drops the wait and a late reply, and the next reader starts it again.
 */
export function typeAhead<T>(ms: number, read: () => Promise<T>): ReadonlyStore<ResourceState<T>> {
  const state = memoryStore<ResourceState<T>>({ status: "pending" })
  let readers = 0
  let run: AbortController | undefined
  const start = () => {
    const { signal } = (run = new AbortController())
    const timer = setTimeout(() => {
      read().then(
        (value) => {
          if (!signal.aborted) state.set({ status: "ready", value })
        },
        (error: unknown) => {
          if (!signal.aborted) state.set({ status: "failed", error })
        },
      )
    }, ms)
    signal.addEventListener("abort", () => clearTimeout(timer))
  }
  return {
    get: () => state.get(),
    subscribe(listener) {
      const off = state.subscribe(listener)
      if (readers++ === 0 && state.get().status === "pending") start()
      let done = false
      return () => {
        if (done) return
        done = true
        off()
        if (--readers === 0) run?.abort()
      }
    },
  }
}
