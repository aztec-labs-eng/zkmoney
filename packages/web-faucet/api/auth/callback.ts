import type { FaucetRequest, FaucetResponse } from "../_lib/http.js"
// Explicit .js extensions: the deployed function runs as native Node ESM.
import {
  GOOGLE_TOKEN_URL,
  getGoogleClientId,
  oauthCallbackUrl,
  SESSION_COOKIE,
  STATE_COOKIE,
  verifyGoogleIdToken,
} from "../_lib/auth.js"
import { expireCookie, parseCookies, serializeCookie } from "../_lib/cookies.js"

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

export default async function handler(req: FaucetRequest, res: FaucetResponse) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" })
  }

  // Redirect with a fixed error code (never reflected attacker text); the SPA
  // maps codes to messages.
  const fail = (code: string) => {
    res.setHeader("Set-Cookie", expireCookie(STATE_COOKIE))
    return res.redirect(302, `/?auth_error=${code}`)
  }

  if (first(req.query.error)) return fail("access_denied")
  const code = first(req.query.code)
  const state = first(req.query.state)
  if (!code || !state) return fail("missing_code")

  const stateCookie = parseCookies(req.headers.cookie)[STATE_COOKIE]
  const [expectedState, nonce] = stateCookie?.split(".") ?? []
  if (!expectedState || !nonce || state !== expectedState) return fail("state_mismatch")

  let idToken: string
  try {
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET
    if (!clientSecret) return fail("not_configured")
    const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: getGoogleClientId(),
        client_secret: clientSecret,
        redirect_uri: oauthCallbackUrl(req),
        grant_type: "authorization_code",
      }),
    })
    if (!tokenRes.ok) {
      console.error("[faucet] token exchange failed: HTTP", tokenRes.status)
      return fail("exchange_failed")
    }
    const tokenJson = (await tokenRes.json()) as { id_token?: string }
    if (!tokenJson.id_token) return fail("exchange_failed")
    idToken = tokenJson.id_token
  } catch (err) {
    console.error("[faucet] token exchange failed:", err instanceof Error ? err.message : err)
    return fail("exchange_failed")
  }

  try {
    const claims = await verifyGoogleIdToken(idToken)
    if (claims.nonce !== nonce) return fail("invalid_token")
    // Session lives exactly as long as the Google JWT; drips re-verify it anyway.
    const maxAge = Math.max(60, claims.expiresAt - Math.floor(Date.now() / 1000))
    res.setHeader("Set-Cookie", [
      expireCookie(STATE_COOKIE),
      serializeCookie(SESSION_COOKIE, idToken, { maxAge }),
    ])
    return res.redirect(302, "/")
  } catch {
    return fail("invalid_token")
  }
}
