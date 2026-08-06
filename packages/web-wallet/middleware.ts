// Vercel Edge Middleware: gates the whole deployment — the SPA, its assets and the /svc/* rewrites
// — behind HTTP basic auth when BASIC_AUTH_USER is set. Returning undefined lets the request
// through, so the gate is off until the project carries the env vars.
//
// It runs ahead of the vercel.json routes, so a 401 also hides the enclave proxy.
//
// The X callback is the one path the gate answers instead of challenging: see
// `renderXCallbackPage`. It is served, not exempted — an exemption would hand back the SPA shell
// whose `/assets/*` bundle is still gated, which boots to a blank page and relays nothing.
import { BASIC_AUTH_CHALLENGE, checkBasicAuth } from "./basicAuth.js"
import {
  X_CALLBACK_PATH,
  renderXCallbackPage,
} from "./src/features/onboarding/xAuthCallbackPage.js"

export default function middleware(request: Request): Response | undefined {
  if (checkBasicAuth(request.headers.get("authorization")) !== "challenge") return undefined

  if (new URL(request.url).pathname === X_CALLBACK_PATH) {
    return new Response(renderXCallbackPage(), {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        // The page reads `code`/`state` off its own URL and writes them to this origin's storage;
        // it loads nothing, so nothing needs to be reachable from it.
        "Content-Security-Policy":
          "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'",
      },
    })
  }

  return new Response("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": BASIC_AUTH_CHALLENGE },
  })
}
