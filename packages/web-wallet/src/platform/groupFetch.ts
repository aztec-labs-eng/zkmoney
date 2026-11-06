import { TimeoutError } from "viem"
import { desktopTorEnabled } from "./desktopBridge"

/** A service whose requests travel in isolation groups. */
export type GroupService = "l1"

const TIMEOUT_MS: Record<GroupService, number> = { l1: 15_000 }

/**
 * Whether requests are kept apart by isolation group: in the Desktop build with Tor on. With Tor off
 * every request leaves from one IP, so splitting them only adds load.
 */
export function groupsIsolated(): boolean {
  return import.meta.env.VITE_DESKTOP_BUILD === "true" && desktopTorEnabled()
}

/** Statuses a `Response` may not carry a body with. */
const NULL_BODY: ReadonlySet<number> = new Set([204, 205, 304])

/**
 * The `fetch` an isolation group's requests to `service` use, one per group's transport. It fails
 * with viem's `TimeoutError` at the service's timeout, since a request signal replaces viem's own.
 * The timeout covers the body too, so it reads the body before it returns.
 */
export function groupFetch(service: GroupService): typeof fetch {
  const ms = TIMEOUT_MS[service]
  return async (input, init) => {
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), ms)
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout.signal]) : timeout.signal
    try {
      const res = await fetch(input, { ...init, signal })
      const body = NULL_BODY.has(res.status) ? null : await res.arrayBuffer()
      return new Response(body, res)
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
