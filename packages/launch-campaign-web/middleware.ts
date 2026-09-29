// Vercel Edge Middleware: gates the whole site behind HTTP basic auth when BASIC_AUTH_USER is
// set, and routes the dedicated invite domain (invite.zk.money/<code>) to the AWS-hosted invite
// landing page. Returning undefined lets the request through. This middleware is the ONLY basic
// auth enforcement: the AWS API runs ungated (its data endpoints carry session auth), so the
// gate is a pre-launch curtain over the site origin, not an access control.
// OG card images skip the gate so link-preview crawlers can fetch them. The wallet's admission
// check does too: it is cross-origin, cannot answer a 401, and is cookie-free and signature-
// authenticated. Invite landing pages pay the gate until launch. The root landing page additionally
// accepts credentials as ?user=&pass= query params so its own OG card can be previewed.
// A header login is remembered with a long-lived cookie the gate then accepts on its own, since
// browsers forget basic-auth credentials when they quit. The query-param hatch issues none.
import {
  BASIC_AUTH_CHALLENGE,
  checkRootQueryAuth,
  gateBasicAuth,
  isPublicBasicAuthPath,
} from "./lib/basicAuth.js"
import { ORIGIN_VERIFY_HEADER } from "./lib/originTrust.js"
import {
  INVITE_CODE_RE,
  INVITE_TAG_PATH_PREFIX,
  inviteTagFromPath,
  inviteTagFromQuery,
} from "./lib/invite/constants.js"

export const config = {
  // Assets and API paths still pay the basic-auth gate in production; nothing here needs the
  // dev-server exclusions of old (local dev runs plain vite, without this middleware).
  matcher: ["/(.*)"],
}

/**
 * When INVITE_LINK_BASE_URL is a bare domain (https://invite.zk.money) and this request is for
 * <that domain>/<code> (a shared coded link), <that domain>/?<tag> (the public tag form) or
 * <that domain>/@<tag> (the path tag form), rewrite
 * it straight to the AWS API's invite landing page (CAMPAIGN_API_ORIGIN, the same origin the
 * vercel.ts rewrites target). The path flavor (a base URL ending in /invite, used in dev) needs no
 * middleware: the vercel.ts /invite/:code rewrite covers it on the app origin.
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
  const segment = url.pathname.slice(1)
  const tag = segment ? inviteTagFromPath(segment) : inviteTagFromQuery(url.search)
  if (!tag && !INVITE_CODE_RE.test(segment)) return undefined
  const landing = tag ? `${INVITE_TAG_PATH_PREFIX}${tag}` : segment
  const dest = `${apiOrigin.replace(/\/$/, "")}/invite/${landing}`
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

/** Adds the remember cookie to whatever hands the request on. */
function remember(response: Response | undefined, setCookie: string | undefined) {
  if (!setCookie) return response
  const out = response ?? new Response(null, { headers: { "x-middleware-next": "1" } })
  out.headers.append("Set-Cookie", setCookie)
  return out
}

export default async function middleware(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url)
  if (isPublicBasicAuthPath(url.pathname, request.method)) {
    return passThrough(request)
  }
  const { verdict, setCookie } = await gateBasicAuth({
    authorization: request.headers.get("authorization"),
    cookie: request.headers.get("cookie"),
  })
  if (verdict === "challenge") {
    if (checkRootQueryAuth(url)) return passThrough(request)
    return new Response("Authentication required", {
      status: 401,
      headers: { "WWW-Authenticate": BASIC_AUTH_CHALLENGE },
    })
  }
  return remember(inviteDomainRewrite(request) ?? passThrough(request), setCookie)
}
