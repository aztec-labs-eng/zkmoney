// Optional site-wide HTTP basic auth, on when BASIC_AUTH_USER is set (empty
// counts as unset). Shared by the Vercel edge middleware and the dev server,
// so no Node APIs here.

export type BasicAuthVerdict = "off" | "ok" | "challenge"

/** Paths that must answer without credentials even when the gate is on: card images fetched by
 * link-preview crawlers, plus the wallet's cross-origin, cookie-free calls — the
 * signature-authenticated admission check and the sign-in challenge it signs. */
export function isPublicBasicAuthPath(pathname: string): boolean {
  if (pathname === "/og.png") return true
  if (pathname === "/api/admission/verify" || pathname === "/api/session/challenge") return true
  return pathname.startsWith("/api/og-images/")
}

/** Root landing page escape hatch: correct `?user=<user>&pass=<pass>` query params substitute
 * for the Authorization header on `/` ONLY, so link-preview crawlers (which cannot answer a 401
 * challenge) can render the landing page's OG card from a shared URL carrying the credentials.
 * Every other path still pays the header gate, including the SPA assets, so a human opening the
 * link is prompted once when they load. */
export function checkRootQueryAuth(
  url: URL,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const user = env.BASIC_AUTH_USER
  if (!user || url.pathname !== "/") return false
  const pass = env.BASIC_AUTH_PASS ?? ""
  return (
    safeEqual(url.searchParams.get("user") ?? "", user) &&
    safeEqual(url.searchParams.get("pass") ?? "", pass)
  )
}

function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a)
  const eb = new TextEncoder().encode(b)
  if (ea.length !== eb.length) return false
  let diff = 0
  for (let i = 0; i < ea.length; i++) diff |= ea[i] ^ eb[i]
  return diff === 0
}

export function checkBasicAuth(
  authorizationHeader: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): BasicAuthVerdict {
  const user = env.BASIC_AUTH_USER
  if (!user) return "off"
  const pass = env.BASIC_AUTH_PASS ?? ""

  if (authorizationHeader?.startsWith("Basic ")) {
    try {
      const decoded = atob(authorizationHeader.slice(6))
      const sep = decoded.indexOf(":")
      if (
        sep !== -1 &&
        safeEqual(decoded.slice(0, sep), user) &&
        safeEqual(decoded.slice(sep + 1), pass)
      ) {
        return "ok"
      }
    } catch {
      // malformed base64
    }
  }
  return "challenge"
}

export const BASIC_AUTH_CHALLENGE = 'Basic realm="zk.money launch campaign"'
