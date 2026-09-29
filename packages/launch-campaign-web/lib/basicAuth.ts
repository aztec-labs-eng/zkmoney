// Optional site-wide HTTP basic auth, on when BASIC_AUTH_USER is set (empty
// counts as unset). Shared by the Vercel edge middleware and the dev server,
// so no Node APIs here.

export type BasicAuthVerdict = "off" | "ok" | "challenge"

/** Requests that must answer without credentials even when the gate is on: card images fetched by
 * link-preview crawlers, the wallet's cross-origin, signature-authenticated calls, and the reminder
 * emails' token-authenticated unsubscribe (the footer link's confirmation page, and the POST that
 * opts out from that page or a mail client's one-click). */
export function isPublicBasicAuthPath(pathname: string, method: string): boolean {
  if (pathname === "/og.png" || pathname === "/api/admission/verify") return true
  if (pathname === "/api/registration/claimed") return true
  if (pathname === "/api/reminders/unsubscribe") return method === "GET" || method === "POST"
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

// Same name and attributes as the AWS edge's cookie (iac/launch-campaign/function).
export const BASIC_AUTH_COOKIE = "__Host-basic-auth"
const REMEMBER_ATTRIBUTES = "Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000"

function cookieValue(header: string | null | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=")
    if (eq !== -1 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim()
  }
  return undefined
}

// Derived from the credentials, so rotating them revokes every remembered browser.
async function rememberToken(user: string, pass: string): Promise<string> {
  const data = new TextEncoder().encode(`${BASIC_AUTH_COOKIE}:${user}:${pass}`)
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data))
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("")
}

/** The header gate plus its memory. Browsers drop basic-auth credentials when they quit, so a
 * header login also issues a long-lived cookie the gate accepts on its own and the prompt shows
 * once per browser. `setCookie` is set when that cookie needs issuing. */
export async function gateBasicAuth(
  headers: { authorization?: string | null; cookie?: string | null },
  env: Record<string, string | undefined> = process.env,
): Promise<{ verdict: BasicAuthVerdict; setCookie?: string }> {
  const user = env.BASIC_AUTH_USER
  if (!user) return { verdict: "off" }
  const token = await rememberToken(user, env.BASIC_AUTH_PASS ?? "")
  const remembered = cookieValue(headers.cookie, BASIC_AUTH_COOKIE)
  if (remembered !== undefined && safeEqual(remembered, token)) return { verdict: "ok" }
  if (checkBasicAuth(headers.authorization, env) !== "ok") return { verdict: "challenge" }
  return { verdict: "ok", setCookie: `${BASIC_AUTH_COOKIE}=${token}; ${REMEMBER_ATTRIBUTES}` }
}
