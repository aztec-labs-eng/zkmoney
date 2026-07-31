// Vercel Edge Middleware: gates the whole deployment — the SPA, its assets and the /svc/* rewrites
// — behind HTTP basic auth when BASIC_AUTH_USER is set. Returning undefined lets the request
// through, so the gate is off until the project carries the env vars.
//
// It runs ahead of the vercel.json routes, so a 401 also hides the enclave proxy.
import { BASIC_AUTH_CHALLENGE, checkBasicAuth } from "./basicAuth.js"

export default function middleware(request: Request): Response | undefined {
  if (checkBasicAuth(request.headers.get("authorization")) !== "challenge") return undefined
  return new Response("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": BASIC_AUTH_CHALLENGE },
  })
}
