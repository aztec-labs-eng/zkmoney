import { TimeoutError } from "viem"
import { desktopTorEnabled } from "./desktopBridge"

/** The services whose requests travel in isolation groups, with the header naming the upstream. */
const SERVICES = {
  l1: { upstreamHeader: "X-Obsidion-L1-Upstream" },
  node: { upstreamHeader: "X-Obsidion-Node-Upstream" },
}

export type GroupService = keyof typeof SERVICES

/** Allows for Tor's latency. */
const TIMEOUT_MS = 30_000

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
 * The `fetch` for one isolation group's requests to `service`, one per group's client; `group` is
 * the group's path segment. It posts to the launcher's `/svc/<service>/<group>` with the real
 * upstream URL in a header, and the launcher gives each group its own connection and Tor circuit.
 * Groups are isolated only with Tor on, where the launcher always offers that proxy. Errors name the
 * real URL, never the proxy path, so the group stays out of error reports. A timeout throws viem's
 * `TimeoutError`, because this fetch's own signal replaces viem's timeout. The timeout covers the
 * body too, so it reads the body before it returns.
 */
export function groupFetch(service: GroupService, group: string): typeof fetch {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), TIMEOUT_MS)
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout.signal]) : timeout.signal
    try {
      // A redirect would leave the launcher's path, so it fails instead.
      const res = await fetch(`${globalThis.location.origin}/svc/${service}/${group}`, {
        ...init,
        headers: upstreamHeaders(service, init?.headers, url),
        signal,
        redirect: "error",
      })
      const body = NULL_BODY.has(res.status) ? null : await res.arrayBuffer()
      return new Response(body, res)
    } catch (err) {
      if (!timeout.signal.aborted || init?.signal?.aborted) throw err
      // The body, which may hold user data, stays out of the error.
      throw new TimeoutError({ body: {}, url })
    } finally {
      clearTimeout(timer)
    }
  }
}

function upstreamHeaders(service: GroupService, init: HeadersInit | undefined, url: string) {
  const headers = new Headers(init)
  // `default` stands for the L1 RPC URL built into this bundle; the launcher has the same URL.
  const baked = service === "l1" && url === import.meta.env.VITE_L1_RPC_URL
  headers.set(SERVICES[service].upstreamHeader, baked ? "default" : url)
  return headers
}
