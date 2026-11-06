import { TimeoutError } from "viem"
import { desktopL1ProxyActive, desktopTorEnabled } from "./desktopBridge"

/** A service whose requests travel in isolation groups. */
export type GroupService = "l1"

const TIMEOUT_MS = 15_000
/** Allows for Tor's latency. */
const TOR_TIMEOUT_MS = 30_000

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
 * The `fetch` for one isolation group's requests to `service`; `group` is the group's path segment.
 * When the launcher offers the `/svc/l1` proxy, it posts to `/svc/l1/<group>` with the real RPC URL
 * in a header, and the launcher gives each group its own connection and Tor circuit. Errors name
 * the real RPC URL, never the proxy path, so the group stays out of error reports. A timeout throws
 * viem's `TimeoutError`, because this fetch's own signal replaces viem's timeout. The timeout covers
 * the body too, so it reads the body before it returns.
 */
export function groupFetch(service: GroupService, group: string): typeof fetch {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    const proxied = desktopL1ProxyActive()
    const ms = proxied && desktopTorEnabled() ? TOR_TIMEOUT_MS : TIMEOUT_MS
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), ms)
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout.signal]) : timeout.signal
    try {
      const res = proxied
        ? // A redirect would leave the launcher's path, so it fails instead.
          await fetch(`${globalThis.location.origin}/svc/${service}/${group}`, {
            ...init,
            headers: upstreamHeaders(init?.headers, url),
            signal,
            redirect: "error",
          })
        : await fetch(input, { ...init, signal })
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

function upstreamHeaders(init: HeadersInit | undefined, url: string): Headers {
  const headers = new Headers(init)
  // `default` stands for the RPC URL built into this bundle; the launcher has the same URL.
  headers.set("X-Obsidion-L1-Upstream", url === import.meta.env.VITE_L1_RPC_URL ? "default" : url)
  return headers
}
