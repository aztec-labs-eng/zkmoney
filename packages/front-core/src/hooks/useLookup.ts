import { useEffect, useState } from "react"
import { keyedLookup, lookupOf } from "./keyedLookup"
import type { Lookup, LookupTiming } from "./keyedLookup"
import { useStore } from "./useStore"

/**
 * The debounced lookup of a key the view holds, such as a typed address. A new key, or one typed
 * again, drops the wait and any late answer and reads "waiting" until its own answer lands. `read`
 * may change between renders; the lookup calls the latest.
 */
export function useLookup<K, V>(
  key: K | undefined,
  read: (key: K) => Promise<V>,
  { delayMs, lateMs }: LookupTiming,
): Lookup<V> {
  const [lookup] = useState(() => keyedLookup(read))
  lookup.reads(read)
  useEffect(() => lookup.hold(key, { delayMs, lateMs }), [lookup, key, delayMs, lateMs])
  return lookupOf(key, useStore(lookup.state))
}
