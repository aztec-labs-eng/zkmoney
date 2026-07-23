import { randomBytes } from "node:crypto"
import type { VercelRequest, VercelResponse } from "@vercel/node"
// Explicit .js extensions: the deployed function runs as native Node ESM.
import {
  GOOGLE_AUTH_URL,
  getGoogleClientId,
  oauthCallbackUrl,
  requestOrigin,
  STATE_COOKIE,
} from "../_lib/auth.js"
import { serializeCookie } from "../_lib/cookies.js"

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" })
  }
  let clientId: string
  try {
    clientId = getGoogleClientId()
  } catch {
    return res.redirect(302, "/?auth_error=not_configured")
  }

  // Google only accepts registered redirect URIs and Vercel deployment/branch
  // hostnames are unbounded, so bounce sign-in to the canonical host first;
  // the state cookie and callback then live there too.
  const canonical = process.env.PUBLIC_BASE_URL?.replace(/\/+$/, "")
  const origin = requestOrigin(req)
  if (canonical && origin && new URL(origin).host !== new URL(canonical).host) {
    return res.redirect(302, `${canonical}/api/auth/login`)
  }

  // state guards the callback against CSRF; nonce binds the issued ID token to
  // this login attempt. Both round-trip via a short-lived cookie.
  const state = randomBytes(16).toString("hex")
  const nonce = randomBytes(16).toString("hex")
  res.setHeader("Set-Cookie", serializeCookie(STATE_COOKIE, `${state}.${nonce}`, { maxAge: 600 }))

  const url = new URL(GOOGLE_AUTH_URL)
  url.searchParams.set("client_id", clientId)
  url.searchParams.set("redirect_uri", oauthCallbackUrl(req))
  url.searchParams.set("response_type", "code")
  url.searchParams.set("scope", "openid email profile")
  url.searchParams.set("state", state)
  url.searchParams.set("nonce", nonce)
  url.searchParams.set("prompt", "select_account")
  return res.redirect(302, url.toString())
}
