// Same-origin analytics ingest proxy, run by the Vercel edge middleware.
//
// A static bundle can hold no secret, so the browser posts to /svc/analytics carrying nothing and
// the edge attaches the key zkmoney-api's gate wants. Ordered after the basic-auth gate, so a gated
// slot's ingest is reachable only to viewers who passed the site gate.
//
// No Node APIs — edge runtime, same constraint as basicAuth.ts.
import { ANALYTICS_INGEST_KEY, ANALYTICS_UPSTREAM } from "./analyticsProxyBuildSecrets.js"

export const ANALYTICS_PREFIX = "/svc/analytics"

/** Ingest routes only: /health and anything added later stay unreachable from a browser. */
const ROUTES = new Set(["/events", "/error-reports", "/paylink-events"])

/** Matches zkmoney-api's own cap, so an oversized beacon dies here rather than at the origin. */
const MAX_BODY_BYTES = 16 * 1024

export const INGEST_KEY_HEADER = "x-ingest-key"

/**
 * Undefined means "not mine" and the caller routes on. Everything inside the prefix is answered
 * here, failures included: falling through hits the SPA rewrite, and index.html with a 200 makes
 * every fire-and-forget beacon look delivered.
 */
export async function proxyAnalytics(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): Promise<Response | undefined> {
  const url = new URL(request.url)
  if (url.pathname !== ANALYTICS_PREFIX && !url.pathname.startsWith(`${ANALYTICS_PREFIX}/`)) {
    return undefined
  }

  const upstream = env.ANALYTICS_UPSTREAM || ANALYTICS_UPSTREAM
  const key = env.ANALYTICS_INGEST_KEY || ANALYTICS_INGEST_KEY
  // Unconfigured is off, not open.
  if (!upstream || !key) return new Response("Not found", { status: 404 })

  const route = url.pathname.slice(ANALYTICS_PREFIX.length)
  if (request.method !== "POST" || !ROUTES.has(route)) {
    return new Response("Not found", { status: 404 })
  }

  const body = await request.text()
  if (body.length > MAX_BODY_BYTES) return new Response("Payload too large", { status: 413 })

  // Built fresh, not forwarded: the inbound request carries the site gate's Authorization header,
  // cookies, and the viewer's address, none of which belong at a service that stores no identity.
  // User-Agent is the exception — the ingest keeps it per row.
  const headers = new Headers({ "content-type": "application/json", [INGEST_KEY_HEADER]: key })
  const userAgent = request.headers.get("user-agent")
  if (userAgent) headers.set("user-agent", userAgent)

  try {
    const res = await fetch(`${upstream}${route}`, { method: "POST", headers, body })
    // Status through, body not: an origin error page is no use to a beacon.
    return new Response(null, { status: res.status })
  } catch {
    // An unreachable origin must not surface as a failure.
    return new Response(null, { status: 204 })
  }
}
