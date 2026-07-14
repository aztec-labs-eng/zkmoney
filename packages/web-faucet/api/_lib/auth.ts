// Google OAuth + session verification. The session cookie stores the raw Google
// ID token (a JWT); every authenticated request re-verifies it against Google's
// JWKS, so a drip is only ever authorized by a currently-valid Google JWT.

import type { IncomingHttpHeaders } from "node:http"
import { createRemoteJWKSet, jwtVerify } from "jose"
import { parseCookies } from "./cookies.js"

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"]

export const SESSION_COOKIE = "faucet_session"
export const STATE_COOKIE = "faucet_oauth_state"

export class AuthError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export type GoogleClaims = {
  /** Google's stable account id (`sub`). Rate-limit key; emails are mutable. */
  sub: string
  email: string
  emailVerified: boolean
  name?: string
  picture?: string
  nonce?: string
  /** Unix seconds. */
  expiresAt: number
}

export function getGoogleClientId(env: Record<string, string | undefined> = process.env): string {
  const id = env.GOOGLE_CLIENT_ID
  if (!id) throw new AuthError(500, "GOOGLE_CLIENT_ID is not configured")
  return id
}

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined

export async function verifyGoogleIdToken(idToken: string): Promise<GoogleClaims> {
  jwks ??= createRemoteJWKSet(new URL(GOOGLE_JWKS_URL))
  let payload
  try {
    ;({ payload } = await jwtVerify(idToken, jwks, {
      issuer: GOOGLE_ISSUERS,
      audience: getGoogleClientId(),
    }))
  } catch (err) {
    if (err instanceof AuthError) throw err
    throw new AuthError(401, "Google session is invalid or expired; sign in again")
  }
  if (typeof payload.sub !== "string" || payload.sub.length === 0) {
    throw new AuthError(401, "Google token carries no subject")
  }
  if (typeof payload.email !== "string" || !payload.email.includes("@")) {
    throw new AuthError(401, "Google token carries no email")
  }
  return {
    sub: payload.sub,
    email: payload.email,
    emailVerified: payload.email_verified === true,
    name: typeof payload.name === "string" ? payload.name : undefined,
    picture: typeof payload.picture === "string" ? payload.picture : undefined,
    nonce: typeof payload.nonce === "string" ? payload.nonce : undefined,
    expiresAt: payload.exp ?? 0,
  }
}

/** Returns null when no session cookie is present; throws AuthError(401) when it fails verification. */
export async function readSession(req: {
  headers: IncomingHttpHeaders
}): Promise<GoogleClaims | null> {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE]
  if (!token) return null
  return verifyGoogleIdToken(token)
}

export function parseAllowedDomains(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(/\s+/)
    .map((domain) => domain.trim().toLowerCase())
    .filter(Boolean)
}

export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf("@")
  if (at <= 0 || at === email.length - 1) return null
  return email.slice(at + 1).toLowerCase()
}

/** Exact domain match only; subdomains do not inherit access. */
export function isEmailAllowed(email: string, allowedDomains: string[]): boolean {
  const domain = emailDomain(email)
  return domain !== null && allowedDomains.includes(domain)
}

export function assertFaucetAccess(
  claims: Pick<GoogleClaims, "email" | "emailVerified">,
  allowedDomains: string[],
): void {
  if (!claims.emailVerified) {
    throw new AuthError(403, "Google account email is not verified")
  }
  if (allowedDomains.length === 0) {
    throw new AuthError(500, "ALLOWED_DOMAINS is not configured")
  }
  if (!isEmailAllowed(claims.email, allowedDomains)) {
    throw new AuthError(403, `${claims.email} is not in an allowed domain`)
  }
}

/** Must match an authorized redirect URI on the Google OAuth client; /auth/google/callback is rewritten to the api function in vercel.json. */
export function oauthCallbackUrl(req: { headers: IncomingHttpHeaders }): string {
  return `${requestBaseUrl(req)}/auth/google/callback`
}

/** Origin the browser actually requested, derived from headers only. */
export function requestOrigin(req: { headers: IncomingHttpHeaders }): string | null {
  const first = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value[0] : value)?.split(",")[0]?.trim()
  const proto = first(req.headers["x-forwarded-proto"]) ?? "https"
  const host = first(req.headers["x-forwarded-host"]) ?? first(req.headers.host)
  return host ? `${proto}://${host}` : null
}

export function requestBaseUrl(req: { headers: IncomingHttpHeaders }): string {
  const configured = process.env.PUBLIC_BASE_URL
  if (configured) return configured.replace(/\/+$/, "")
  const origin = requestOrigin(req)
  if (!origin) throw new AuthError(500, "Cannot determine request host")
  return origin
}
