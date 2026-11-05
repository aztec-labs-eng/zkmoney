import { TimeoutError } from "viem"

/** A service whose requests travel in isolation groups. */
export type GroupService = "l1"

const TIMEOUT_MS: Record<GroupService, number> = { l1: 15_000 }

/**
 * The `fetch` an isolation group's requests to `service` use, one per group's transport. It fails
 * with viem's `TimeoutError` at the service's timeout, since a request signal replaces viem's own.
 */
export function groupFetch(service: GroupService): typeof fetch {
  const ms = TIMEOUT_MS[service]
  return async (input, init) => {
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), ms)
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout.signal]) : timeout.signal
    try {
      return await fetch(input, { ...init, signal })
    } catch (err) {
      if (!timeout.signal.aborted || init?.signal?.aborted) throw err
      // The body, which may hold user data, stays out of the error.
      throw new TimeoutError({
        body: {},
        url: input instanceof Request ? input.url : String(input),
      })
    } finally {
      clearTimeout(timer)
    }
  }
}
