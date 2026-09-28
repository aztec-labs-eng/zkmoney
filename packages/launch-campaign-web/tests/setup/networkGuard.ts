/**
 * The canonical suite may reach only loopback. The guard refuses any other fetch before it reaches
 * the transport and records it, so a teardown check can fail the test even when the caller swallows
 * the rejection, as the fire-and-forget metrics ping does.
 */

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"])

/** Where the installed guard is kept, so tests can check that it is still in place. */
export const NETWORK_GUARD = Symbol.for("launch-campaign-web.networkGuard")

export type NetworkGuard = {
  fetch: typeof fetch
  /** The refused URLs (origin and path) since the last call, oldest first; clears them. */
  takeViolations(): string[]
}

export function createNetworkGuard(transport: typeof fetch): NetworkGuard {
  const violations: string[] = []
  const guarded = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const raw = input instanceof Request ? input.url : String(input)
    let url: URL
    try {
      // A relative URL resolves against no host in Node, so the transport refuses it itself.
      url = new URL(raw, "http://localhost")
    } catch {
      violations.push(`unparseable URL: ${raw}`)
      return Promise.reject(new Error(`test fetch refused: unparseable URL ${raw}`))
    }
    if (!LOOPBACK.has(url.hostname)) {
      violations.push(`${url.origin}${url.pathname}`)
      return Promise.reject(new Error(`test fetch refused: ${url.origin} is not loopback`))
    }
    return transport(input, init)
  }
  return { fetch: guarded as typeof fetch, takeViolations: () => violations.splice(0) }
}

/** Throws when the guard refused anything since the last check. */
export function assertNoViolations(guard: NetworkGuard): void {
  const violations = guard.takeViolations()
  if (violations.length > 0) {
    throw new Error(`the test tried to reach a non-loopback host: ${violations.join(", ")}`)
  }
}
