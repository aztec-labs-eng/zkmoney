// Same-origin analytics ingest proxy, run by the Vercel edge middleware: a static bundle can hold no
// secret, so the browser posts here carrying nothing and the edge attaches the key zkmoney-api wants.
// No Node APIs — edge runtime, same constraint as basicAuth.ts.
import { ANALYTICS_INGEST_KEY, ANALYTICS_UPSTREAM } from "./analyticsProxyBuildSecrets.js"

export const ANALYTICS_PREFIX = "/svc/analytics"

/** Ingest routes only: /health and anything added later stay unreachable from a browser. */
const ROUTES = new Set(["/events", "/error-reports", "/paylink-events"])

/** Matches zkmoney-api's own cap. */
const MAX_BODY_BYTES = 16 * 1024

export const INGEST_KEY_HEADER = "x-ingest-key"

/**
 * Undefined means "not mine" and the caller routes on. Everything inside the prefix is answered here,
 * failures included: falling through hits the SPA rewrite, and index.html with a 200 makes every
 * fire-and-forget beacon look delivered.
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

  // Built fresh, not forwarded: the inbound request's Authorization header, cookies and the viewer's
  // address don't belong at a service that stores no identity. User-Agent is kept per row.
  const headers = new Headers({ "content-type": "application/json", [INGEST_KEY_HEADER]: key })
  const userAgent = request.headers.get("user-agent")
  if (userAgent) headers.set("user-agent", userAgent)

  try {
    const res = await fetch(`${upstream}${route}`, { method: "POST", headers, body })
    // Status through, body not: an origin error page is no use to a beacon.
    return new Response(null, { status: res.status })
  } catch {
    return new Response(null, { status: 204 })
  }
}
