import { resource, type Resource } from "./resource"
import type { ReadonlyStore } from "./store"

/**
 * The answer for a key the user is typing, read once the key has held for `delayMs`. A new key
 * aborts the wait or the read in flight, so a late answer is dropped. An undefined key stays
 * pending. A failed read waits for `retry()`. `close()` stops hearing the key.
 */
export function debouncedLookup<K, V>(
  name: string,
  key: ReadonlyStore<K | undefined>,
  delayMs: number,
  read: (key: K, signal: AbortSignal) => Promise<V>,
): Resource<V> {
  const changes = (on: () => void) => key.subscribe(on)
  // eslint-disable-next-line local/legacy-read -- ZKM-1914
  return resource(name, { from: [], backoff: "manual", changes }, async (_, { signal }) => {
    const current = key.get()
    if (current === undefined) return undefined
    await new Promise<void>((settle) => {
      const timer = setTimeout(settle, delayMs)
      signal.addEventListener("abort", () => (clearTimeout(timer), settle()))
    })
    return signal.aborted ? undefined : read(current, signal)
  })
}
