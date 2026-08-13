// Vercel Edge Middleware: gates the whole site behind HTTP basic auth when
// BASIC_AUTH_USER is set, and routes the dedicated invite domain
// (invite.zk.money/<code>) into the invite landing page. Returning undefined
// lets the request through.
import { BASIC_AUTH_CHALLENGE, checkBasicAuth } from "./lib/basicAuth.js"
import { INVITE_CODE_RE } from "./lib/invite/constants.js"

export const config = {
  // Skip Vite's dev-server internals (module graph, HMR client, pre-bundled
  // deps): under `vercel dev` every matched request pays a middleware
  // invocation (~0.6s), and a dev page load is dozens of module requests.
  // These paths don't exist in production builds, where everything real
  // (including /assets) stays behind the gate.
  matcher: ["/((?!src/|@vite/|@react-refresh|@fs/|@id/|node_modules/).*)"],
}

/**
 * When INVITE_LINK_BASE_URL is a bare domain (https://invite.zk.money) and this request is for
 * <that domain>/<code>, rewrite it straight to the invite-visit function route. The path flavor
 * (a base URL ending in /invite, used in dev) needs no middleware: the vercel.json
 * /invite/:code rewrite covers it on the app origin.
 */
export function inviteDomainRewrite(
  request: Request,
  inviteBaseUrl = process.env.INVITE_LINK_BASE_URL,
): Response | undefined {
  if (!inviteBaseUrl) return undefined
  let base: URL
  try {
    base = new URL(inviteBaseUrl)
  } catch {
    return undefined
  }
  if (base.pathname !== "/" && base.pathname !== "") return undefined
  const url = new URL(request.url)
  if (url.host !== base.host) return undefined
  const code = url.pathname.slice(1)
  if (!INVITE_CODE_RE.test(code)) return undefined
  const dest = new URL(`/api/index?apiPath=${encodeURIComponent(`invite-visit/${code}`)}`, url)
  return new Response(null, { headers: { "x-middleware-rewrite": dest.toString() } })
}

export default function middleware(request: Request): Response | undefined {
  if (checkBasicAuth(request.headers.get("authorization")) === "challenge") {
    return new Response("Authentication required", {
      status: 401,
      headers: { "WWW-Authenticate": BASIC_AUTH_CHALLENGE },
    })
  }
  return inviteDomainRewrite(request)
}
