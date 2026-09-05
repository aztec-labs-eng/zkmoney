// Vercel Edge Middleware: gates the whole site behind HTTP basic auth when BASIC_AUTH_USER is
// set, and routes the dedicated invite domain (invite.zk.money/<code>) to the AWS-hosted invite
// landing page. Returning undefined lets the request through. This middleware is the ONLY basic
// auth enforcement: the AWS API runs ungated (its data endpoints carry session auth), so the
// gate is a pre-launch curtain over the site origin, not an access control.
// Shared invite links and their OG card images skip the gate (isPublicInvitePath): link-preview
// crawlers fetch them anonymously, and so does the wallet's admission check (ADMISSION_VERIFY_PATH):
// the wallet calls it cross-origin on every campaign hand-off, cannot answer a 401, and the route
// is cookie-free and signature-authenticated. The root landing page additionally accepts the
// credentials as ?user=&pass= query params (checkRootQueryAuth), so its own OG card can be
// previewed too.
import {
  BASIC_AUTH_CHALLENGE,
  checkBasicAuth,
  checkRootQueryAuth,
  isPublicInvitePath,
} from "./lib/basicAuth.js"
import { ORIGIN_VERIFY_HEADER } from "./lib/originTrust.js"
import { INVITE_CODE_RE } from "./lib/invite/constants.js"

/** The wallet's cross-origin admission check (src/api/app.ts), every method so the preflight passes. */
const ADMISSION_VERIFY_PATH = "/api/admission/verify"

export const config = {
  // Assets and API paths still pay the basic-auth gate in production; nothing here needs the
  // dev-server exclusions of old (local dev runs plain vite, without this middleware).
  matcher: ["/(.*)"],
}

/**
 * When INVITE_LINK_BASE_URL is a bare domain (https://invite.zk.money) and this request is for
 * <that domain>/<code>, rewrite it straight to the AWS API's invite landing page
 * (CAMPAIGN_API_ORIGIN, the same origin the vercel.ts rewrites target). The path flavor (a base
 * URL ending in /invite, used in dev) needs no middleware: the vercel.ts /invite/:code rewrite
 * covers it on the app origin.
 */
export function inviteDomainRewrite(
  request: Request,
  inviteBaseUrl = process.env.INVITE_LINK_BASE_URL,
  apiOrigin = process.env.CAMPAIGN_API_ORIGIN,
): Response | undefined {
  if (!inviteBaseUrl || !apiOrigin) return undefined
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
  const dest = `${apiOrigin.replace(/\/$/, "")}/invite/${code}`
  return new Response(null, { headers: { "x-middleware-rewrite": dest, ...originStamp(request) } })
}

/**
 * Marks a request as having come through our edge. The AWS API origin is a public domain anything
 * can dial directly and set its own `x-forwarded-for` on, so the API reads forwarded addresses only
 * when this stamp is present (lib/originTrust.ts). No secret configured, no stamp, and the API
 * keeps trusting them on their own.
 *
 * Vercel treats `x-middleware-override-headers` as the complete set of request headers to forward
 * and deletes every header it does not name, so the list carries the whole incoming set plus the
 * stamp. A stamp the client sent itself is overwritten here.
 */
function originStamp(request: Request): Record<string, string> {
  const secret = process.env.CAMPAIGN_ORIGIN_SECRET?.trim()
  if (!secret) return {}
  const forwarded = new Headers(request.headers)
  forwarded.set(ORIGIN_VERIFY_HEADER, secret)
  const stamp: Record<string, string> = {}
  const names: string[] = []
  for (const [name, value] of forwarded) {
    stamp[`x-middleware-request-${name}`] = value
    names.push(name)
  }
  stamp["x-middleware-override-headers"] = names.join(",")
  return stamp
}

/** Hands the request on unchanged, carrying the stamp when one is configured. */
function passThrough(request: Request): Response | undefined {
  const stamp = originStamp(request)
  if (Object.keys(stamp).length === 0) return undefined
  return new Response(null, { headers: { "x-middleware-next": "1", ...stamp } })
}

export default function middleware(request: Request): Response | undefined {
  // The invite-domain rewrite runs before the gate: <invite-domain>/<code> is the same public
  // share surface as /invite/<code>, just in its dedicated-domain flavor.
  const rewrite = inviteDomainRewrite(request)
  if (rewrite) return rewrite
  const url = new URL(request.url)
  if (isPublicInvitePath(url.pathname) || url.pathname === ADMISSION_VERIFY_PATH) {
    return passThrough(request)
  }
  if (checkBasicAuth(request.headers.get("authorization")) === "challenge") {
    if (checkRootQueryAuth(url)) return passThrough(request)
    return new Response("Authentication required", {
      status: 401,
      headers: { "WWW-Authenticate": BASIC_AUTH_CHALLENGE },
    })
  }
  return passThrough(request)
}
