// Vercel Edge Middleware: gates the whole site behind HTTP basic auth when
// BASIC_AUTH_USER is set. Returning undefined lets the request through.
import { BASIC_AUTH_CHALLENGE, checkBasicAuth } from "./lib/basicAuth.js"

export const config = {
  // Skip Vite's dev-server internals (module graph, HMR client, pre-bundled
  // deps): under `vercel dev` every matched request pays a middleware
  // invocation (~0.6s), and a dev page load is dozens of module requests.
  // These paths don't exist in production builds, where everything real
  // (including /assets) stays behind the gate.
  matcher: ["/((?!src/|@vite/|@react-refresh|@fs/|@id/|node_modules/).*)"],
}

export default function middleware(request: Request): Response | undefined {
  if (checkBasicAuth(request.headers.get("authorization")) !== "challenge") return undefined
  return new Response("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": BASIC_AUTH_CHALLENGE },
  })
}
