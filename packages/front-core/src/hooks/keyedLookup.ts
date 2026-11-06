import { memoryStore } from "../engine/store"

/** What a lookup has said about the key it was given. */
export type LookupState<K, V> =
  | { key: K; status: "late" }
  | { key: K; status: "answered"; value: V }
  | { key: K; status: "failed"; error: unknown }

/** What a view reads for its current key: idle without one, waiting until its own answer lands. */
export type Lookup<V> =
  | { status: "idle" }
  | { status: "waiting"; late: boolean }
  | { status: "answered"; value: V }
  | { status: "failed"; error: unknown }

export interface LookupTiming {
  /** The key must hold this long before it is read. */
  delayMs: number
  /** With no answer by then, the lookup reads late until it lands. */
  lateMs?: number
}

/** A view's read of `state` for the key it holds now. */
export function lookupOf<K, V>(key: K | undefined, state?: LookupState<K, V>): Lookup<V> {
  if (key === undefined) return { status: "idle" }
  if (state?.key !== key) return { status: "waiting", late: false }
  return state.status === "late" ? { status: "waiting", late: true } : state
}

/** A lookup over the keys a view holds in turn. Every wait calls the read given last. */
export function keyedLookup<K, V>(read: (key: K) => Promise<V>) {
  const state = memoryStore<LookupState<K, V> | undefined>(undefined)
  let stop = () => {}
  return {
    state: state.readonly,
    reads: (next: (key: K) => Promise<V>) => void (read = next),
    /**
     * Drops the last key's wait, answer and state, then reads `key` once it has held for `delayMs`.
     * The returned stop drops this key's wait and any late answer.
     */
    hold(key: K | undefined, { delayMs, lateMs }: LookupTiming) {
      stop()
      state.set(undefined)
      if (key === undefined) return (stop = () => {})
      let live = true
      const settle = (next: LookupState<K, V>) => live && state.set(next)
      const timer = setTimeout(() => {
        read(key).then(
          (value) => settle({ key, status: "answered", value }),
          (error: unknown) => settle({ key, status: "failed", error }),
        )
      }, delayMs)
      const late = lateMs
        ? setTimeout(() => !state.get() && settle({ key, status: "late" }), lateMs)
        : undefined
      return (stop = () => {
        live = false
        clearTimeout(timer)
        clearTimeout(late)
      })
    },
  }
}
