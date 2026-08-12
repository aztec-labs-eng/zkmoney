// Vercel Edge Middleware: gates the whole deployment — the SPA, its assets and the /svc/* rewrites
// — behind HTTP basic auth when BASIC_AUTH_USER is set, then serves the analytics ingest proxy.
// Returning undefined lets the request through, so both gates are off until the env vars exist.
//
// It runs ahead of the vercel.json routes, so the 401 also hides the enclave proxy and the
// analytics proxy answers before the SPA fallback can swallow its path.
import { proxyAnalytics } from "./analyticsProxy.js"
import { BASIC_AUTH_CHALLENGE, checkBasicAuth } from "./basicAuth.js"

export default async function middleware(request: Request): Promise<Response | undefined> {
  if (checkBasicAuth(request.headers.get("authorization")) === "challenge") {
    return new Response("Authentication required", {
      status: 401,
      headers: { "WWW-Authenticate": BASIC_AUTH_CHALLENGE },
    })
  }
  // Site gate first: on a gated slot, reaching the ingest means passing basic auth.
  return proxyAnalytics(request)
}
