// Vercel Edge Middleware: gates the whole site (static SPA + api) behind HTTP
// basic auth when BASIC_AUTH_USER is set. Returning undefined lets the request
// through.
import { BASIC_AUTH_CHALLENGE, gateBasicAuth } from "./api/_lib/basicAuth.js"

export default async function middleware(request: Request): Promise<Response | undefined> {
  const { verdict, setCookie } = await gateBasicAuth({
    authorization: request.headers.get("authorization"),
    cookie: request.headers.get("cookie"),
  })
  if (verdict === "challenge") {
    return new Response("Authentication required", {
      status: 401,
      headers: { "WWW-Authenticate": BASIC_AUTH_CHALLENGE },
    })
  }
  if (!setCookie) return undefined
  // Pass through, adding the cookie to the origin's response.
  return new Response(null, { headers: { "x-middleware-next": "1", "Set-Cookie": setCookie } })
}
