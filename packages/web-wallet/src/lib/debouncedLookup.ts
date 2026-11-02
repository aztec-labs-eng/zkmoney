import { resource, type ReadonlyStore, type Resource } from "@obsidion/front-core"

/** Waits `ms`; an abort leaves it pending, and the resource drops the build it ended. */
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener("abort", () => clearTimeout(timer))
  })

/**
 * A read of what a field holds, `ms` after its input last changed. A newer input aborts the read in
 * flight, and a read that answers undefined leaves the lookup pending.
 */
export function debouncedLookup<I, T>(
  name: string,
  input: ReadonlyStore<I>,
  ms: number,
  read: (input: I) => Promise<T | undefined>,
): Resource<T> {
  return resource(
    name,
    { from: [], backoff: "manual", changes: (changed) => input.subscribe(changed) },
    async (_, { signal }) => {
      await sleep(ms, signal)
      return read(input.get())
    },
  )
}
