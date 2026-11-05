import { resource, type Resource } from "@obsidion/front-core"

/** A promise kept until it fails, so one read serves every caller and a failure is retried. */
export function once<T>(make: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined
  return () => {
    if (!pending) {
      const made = make()
      pending = made
      made.catch(() => {
        if (pending === made) pending = undefined
      })
    }
    return pending
  }
}

const LAZY = { from: [], lazy: true, backoff: "manual" } as const

/** Any value but `undefined`, which a build returns to stay pending. */
type Defined = NonNullable<unknown> | null

/**
 * A lazy read kept for `keepMs` (0: one demand). A demand reads it again once it failed or aged, so
 * the next reader retries a failure and nothing retries on its own.
 */
export function pageRead<T extends Defined>(
  name: string,
  get: (signal: AbortSignal) => Promise<T>,
  keepMs = Infinity,
) {
  let at = 0
  const read = resource(name, LAZY, (_, { signal }) => ((at = Date.now()), get(signal)))
  return {
    ...read,
    demand() {
      const { status } = read.get()
      if (status === "failed" || (status === "ready" && Date.now() - at >= keepMs)) read.retry()
      read.demand()
    },
  } satisfies Resource<T>
}

/** One {@link pageRead} per `key`, by default the first argument (an address) in lowercase. */
export function keyedRead<A extends [string, ...unknown[]], T extends Defined>(
  name: string,
  get: (...args: A) => Promise<T>,
  {
    key = (...args) => args[0].toLowerCase(),
    keepMs,
  }: { key?: (...args: A) => string; keepMs?: number } = {},
) {
  const reads = new Map<string, Resource<T>>()
  return (...args: A): Resource<T> => {
    const k = key(...args)
    let read = reads.get(k)
    if (!read) reads.set(k, (read = pageRead(`${name}:${k}`, () => get(...args), keepMs)))
    return read
  }
}
