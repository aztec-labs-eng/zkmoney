// Vercel Edge Middleware: gates the whole site (static SPA + api) behind HTTP
// basic auth when BASIC_AUTH_USER is set. Returning undefined lets the request
// through.
import { BASIC_AUTH_CHALLENGE, checkBasicAuth } from "./api/_lib/basicAuth.js"

export default function middleware(request: Request): Response | undefined {
  if (checkBasicAuth(request.headers.get("authorization")) !== "challenge") return undefined
  return new Response("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": BASIC_AUTH_CHALLENGE },
  })
}
