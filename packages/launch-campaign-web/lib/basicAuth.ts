// Optional site-wide HTTP basic auth, on when BASIC_AUTH_USER is set (empty
// counts as unset). Shared by the Vercel edge middleware and the dev server,
// so no Node APIs here.

import { INVITE_CODE_RE } from "./invite/constants"

export type BasicAuthVerdict = "off" | "ok" | "challenge"

/** Paths that must answer without credentials even when the gate is on: link-preview crawlers
 * (Slack, iMessage, X) fetch shared invite links anonymously, and a 401 kills the card. Covers
 * the invite landing page (both mounts) and the card images its og:image can point at. */
export function isPublicInvitePath(pathname: string): boolean {
  if (pathname === "/og.png" || pathname.startsWith("/api/og-images/")) return true
  const invite = pathname.match(/^\/(?:invite|api\/invite-visit)\/([^/]+)$/)
  return invite !== null && INVITE_CODE_RE.test(invite[1])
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
