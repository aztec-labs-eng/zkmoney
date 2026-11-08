import { liveStore } from "./liveStore"
import type { QueryEntry } from "./query"
import type { ReadonlyStore } from "./store"

/** What a lookup says about the key it holds: idle without one, waiting until its answer lands. */
export type Lookup<V> =
  | { status: "idle" }
  | { status: "waiting"; late: boolean }
  | { status: "answered"; value: V }
  | { status: "failed"; error: unknown }

/** A lookup's answer, with the key it answers. */
export type LookupState<K, V> = Lookup<V> & { key: K | undefined }

export interface LookupTiming {
  /** The key must hold this long before it is read. */
  delayMs: number
  /** With no answer by then, the lookup reads late until it lands. */
  lateMs?: number
}

export interface LookupStore<K, V> extends ReadonlyStore<LookupState<K, V>> {
  /** Reads the held key again now. */
  retry(): void
}

/**
 * The answer for a key a user is typing: its query entry, read once the key has held for
 * `delayMs`. A new key drops the wait and any answer still out, and reads "waiting" until the
 * entry's read for that key settles. Works only while subscribed.
 */
export function lookup<K, V>(
  key: ReadonlyStore<K | undefined>,
  entry: (key: K) => QueryEntry<V>,
  { delayMs, lateMs }: LookupTiming,
): LookupStore<K, V> {
  let again = () => {}
  const store = liveStore<LookupState<K, V>>(idle(key.get()), {
    whileSubscribed(set) {
      let stop = () => {}
      const hold = (k: K | undefined, waitMs: number) => {
        stop()
        if (k === undefined) return set(idle(k))
        set({ key: k, status: "waiting", late: false })
        const reading = new AbortController()
        let answered = false
        const settle = (next: LookupState<K, V>) => {
          if (reading.signal.aborted) return
          answered = true
          set(next)
        }
        const read = () =>
          void entry(k)
            .read(reading.signal)
            .then(
              (value) => settle({ key: k, status: "answered", value }),
              (error: unknown) => settle({ key: k, status: "failed", error }),
            )
        const timer = setTimeout(read, waitMs)
        const late = lateMs
          ? setTimeout(() => answered || set({ key: k, status: "waiting", late: true }), lateMs)
          : undefined
        stop = () => {
          reading.abort()
          clearTimeout(timer)
          clearTimeout(late)
        }
      }
      let held = key.get()
      hold(held, delayMs)
      const off = key.subscribe(() => {
        if (Object.is(key.get(), held)) return
        hold((held = key.get()), delayMs)
      })
      again = () => hold(held, 0)
      return () => {
        off()
        stop()
        again = () => {}
      }
    },
  })
  return { ...store, retry: () => again() }
}

function idle<K, V>(key: K | undefined): LookupState<K, V> {
  return key === undefined ? { key, status: "idle" } : { key, status: "waiting", late: false }
}
