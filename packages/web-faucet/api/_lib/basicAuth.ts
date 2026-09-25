// Optional site-wide HTTP basic auth, on when BASIC_AUTH_USER is set (empty
// counts as unset). Shared by the Vercel edge middleware and the dev server,
// so no Node APIs here.
import { parseCookies, serializeCookie } from "./cookies.js"

export type BasicAuthVerdict = "off" | "ok" | "challenge"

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

export const BASIC_AUTH_CHALLENGE = 'Basic realm="zk.money faucet"'

export const BASIC_AUTH_COOKIE = "faucet_basic_auth"
const REMEMBER_SECONDS = 365 * 24 * 60 * 60

// Derived from the credentials, so rotating them revokes every remembered browser.
async function rememberToken(user: string, pass: string): Promise<string> {
  const data = new TextEncoder().encode(`${BASIC_AUTH_COOKIE}:${user}:${pass}`)
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data))
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("")
}

// Browsers drop basic-auth credentials when they quit. A header login also issues a long-lived
// cookie the gate accepts on its own, so the prompt shows once per browser. `setCookie` is set
// when that cookie needs issuing.
export async function gateBasicAuth(
  headers: { authorization?: string | null; cookie?: string | null },
  env: Record<string, string | undefined> = process.env,
): Promise<{ verdict: BasicAuthVerdict; setCookie?: string }> {
  const user = env.BASIC_AUTH_USER
  if (!user) return { verdict: "off" }
  const token = await rememberToken(user, env.BASIC_AUTH_PASS ?? "")
  const remembered = parseCookies(headers.cookie ?? undefined)[BASIC_AUTH_COOKIE]
  if (remembered !== undefined && safeEqual(remembered, token)) return { verdict: "ok" }
  if (checkBasicAuth(headers.authorization, env) !== "ok") return { verdict: "challenge" }
  return {
    verdict: "ok",
    setCookie: serializeCookie(BASIC_AUTH_COOKIE, token, { maxAge: REMEMBER_SECONDS }),
  }
}
