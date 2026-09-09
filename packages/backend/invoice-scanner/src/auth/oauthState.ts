/**
 * The `state` parameter and its PKCE partner.
 *
 * `state` is an HMAC-signed tenant + nonce + expiry, so the callback knows which tenant it is
 * finishing. A signed state on its own proves nothing about who started the flow — it travels the
 * same browser and replays — so /start also sets a cookie holding that nonce and the PKCE verifier,
 * and the callback spends the code only when the two nonces match.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"

import { HttpError } from "../httpError.js"

export const STATE_TTL_SECONDS = 600
export const PKCE_COOKIE = "obsidion_scanner_flow"

export interface OAuthState {
  tenant: string
  nonce: string
  exp: number
}

export interface StartedFlow {
  state: string
  codeChallenge: string
  /** Cookie value carrying the nonce + PKCE verifier; the router sets it HttpOnly. */
  cookie: string
}

export interface FlowCookie {
  nonce: string
  codeVerifier: string
}

function sign(secret: string, body: string): string {
  return createHmac("sha256", secret).update(body).digest("base64url")
}

function pack(secret: string, payload: unknown): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url")
  return `${body}.${sign(secret, body)}`
}

function unpack<T>(secret: string, raw: string | undefined, label: string): T {
  const dot = raw?.lastIndexOf(".") ?? -1
  if (!raw || dot <= 0) throw new HttpError(400, `malformed ${label}`)
  const body = raw.slice(0, dot)
  const mac = Buffer.from(raw.slice(dot + 1))
  const expected = Buffer.from(sign(secret, body))
  if (mac.length !== expected.length || !timingSafeEqual(mac, expected)) {
    throw new HttpError(400, `bad ${label} signature`)
  }
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T
  } catch {
    throw new HttpError(400, `malformed ${label}`)
  }
}

export function startFlow(
  secret: string,
  tenant: string,
  nowSec = Math.floor(Date.now() / 1000),
): StartedFlow {
  const nonce = randomBytes(16).toString("base64url")
  const codeVerifier = randomBytes(32).toString("base64url")
  return {
    state: pack(secret, { tenant, nonce, exp: nowSec + STATE_TTL_SECONDS } satisfies OAuthState),
    codeChallenge: createHash("sha256").update(codeVerifier).digest("base64url"),
    cookie: pack(secret, { nonce, codeVerifier } satisfies FlowCookie),
  }
}

export function verifyState(
  secret: string,
  raw: string | undefined,
  nowSec = Math.floor(Date.now() / 1000),
): OAuthState {
  const state = unpack<OAuthState>(secret, raw, "state")
  if (!state.tenant || !state.nonce) throw new HttpError(400, "malformed state")
  if (state.exp <= nowSec) throw new HttpError(400, "state expired")
  return state
}

export function readFlowCookie(secret: string, raw: string | undefined): FlowCookie {
  const cookie = unpack<FlowCookie>(secret, raw, "flow cookie")
  if (!cookie.nonce || !cookie.codeVerifier) throw new HttpError(400, "malformed flow cookie")
  return cookie
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of header?.split(";") ?? []) {
    const eq = part.indexOf("=")
    if (eq <= 0) continue
    out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim())
  }
  return out
}
