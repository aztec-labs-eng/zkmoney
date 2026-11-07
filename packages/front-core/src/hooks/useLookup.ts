import { useEffect, useMemo, useState } from "react"
import { lookup, type Lookup, type LookupTiming } from "../engine/lookup"
import type { QueryEntry } from "../engine/query"
import { memoryStore } from "../engine/store"
import { useStore } from "./useStore"

/**
 * The lookup of a key the view holds, such as a typed address: `entry` read once the key settles.
 * A new key reads "waiting" from its first render until its own answer lands.
 */
export function useLookup<K, V>(
  key: K | undefined,
  entry: (key: K) => QueryEntry<V>,
  timing: LookupTiming,
): Lookup<V> & { retry(): void } {
  const [held] = useState(() => memoryStore(key))
  const { delayMs, lateMs } = timing
  // A new query reads the held key again.
  const answer = useMemo(
    () => lookup(held.readonly, entry, { delayMs, lateMs }),
    [held, entry, delayMs, lateMs],
  )
  useEffect(() => held.set(key), [held, key])
  const state = useStore(answer)
  const current: Lookup<V> = Object.is(state.key, key)
    ? state
    : key === undefined
    ? { status: "idle" }
    : { status: "waiting", late: false }
  return { ...current, retry: answer.retry }
}
