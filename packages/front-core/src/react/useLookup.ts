import { useEffect, useMemo, useState } from "react"
import {
  debounced,
  lookup,
  type DebouncedKey,
  type Lookup,
  type LookupTiming,
} from "../engine/runtime/lookup"
import type { QueryEntry } from "../engine/runtime/query"
import { memoryStore } from "../engine/store/store"
import { useStore } from "./useStore"

export function useLookup<K, V>(
  key: K | undefined,
  entry: (key: K) => QueryEntry<V>,
  timing: LookupTiming,
): Lookup<V> & { retry(): void } {
  const [typed] = useState(() => memoryStore(key))
  const { delayMs, lateMs } = timing
  const answer = useMemo(
    () => lookup(typed.readonly, entry, { delayMs, lateMs }),
    [typed, entry, delayMs, lateMs],
  )
  useEffect(() => typed.set(key), [typed, key])
  const state = useStore(answer)
  const current: Lookup<V> = Object.is(state.key, key)
    ? state
    : key === undefined
    ? { status: "idle" }
    : { status: "waiting", late: false }
  return { ...current, retry: answer.retry }
}

export function useDebouncedKey<K>(key: K, ms: number): DebouncedKey<K> {
  const [typed] = useState(() => memoryStore(key))
  const keys = useMemo(() => debounced(typed.readonly, ms), [typed, ms])
  useEffect(() => typed.set(key), [typed, key])
  return useStore(keys)
}
