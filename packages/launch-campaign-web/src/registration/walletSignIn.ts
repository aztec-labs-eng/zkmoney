/**
 * A campaign sign-in runs in the wallet (`openWalletEnter`), which holds the bootstrap key after its
 * passkey assertion but not this origin's session cookie. So the campaign mints an intent first and
 * carries it over; the wallet signs a proof over that intent for a nameless account and comes back
 * with it in the URL fragment; this page posts the proof from its own origin and gets the cookie.
 * The intent stays in this tab's sessionStorage, so only a return this tab asked for can sign it
 * in: a proof another site crafts, or one signed for someone else's intent, is refused before any
 * request. The server refuses a state a second time.
 */

import { WALLET_SESSION_STATE_RE } from "../../lib/walletSession"
import { rememberCampaignSession } from "./campaignSession"
import { sitePath } from "../../lib/sitePath"

const INTENT_KEY = "lcw.wallet-signin"
const RETURN_PARAM = "signin"
/** An intent older than this is not the sign-in a return answers. */
const INTENT_MAX_AGE_MS = 15 * 60 * 1000
/** Covers the whole exchange, body included. */
export const WALLET_SIGN_IN_TIMEOUT_MS = 15_000

export interface WalletSessionProof {
  address: string
  state: string
  /** Unix seconds, from the wallet's clock. */
  timestamp: number
  signature: string
}

export type WalletSignInOutcome =
  /** The session is open; the shell restores it as a joined user. */
  | "signed-in"
  /** The key never signed up here: the landing page's "Choose your tag" is the way on. */
  | "unknown-account"
  /** Not the sign-in this tab asked for, or a proof the server no longer takes: sign in again. */
  | "refused"
  /** The request did not answer; the same proof can be posted again. */
  | "failed"

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}

function fromBase64url(text: string): string {
  const padded = text
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(text.length / 4) * 4, "=")
  return atob(padded)
}

/** Mints the intent a return must answer and keeps it for this tab. */
export function beginWalletSignIn(): string {
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)))
  try {
    sessionStorage.setItem(INTENT_KEY, JSON.stringify({ state, at: Date.now() }))
  } catch {
    // Without it the return is refused and the user signs in again; nothing worse.
  }
  return state
}

function pendingIntent(): string | null {
  try {
    const raw = sessionStorage.getItem(INTENT_KEY)
    if (!raw) return null
    const { state, at } = JSON.parse(raw) as { state?: unknown; at?: unknown }
    if (typeof state !== "string" || typeof at !== "number") return null
    return Date.now() - at <= INTENT_MAX_AGE_MS ? state : null
  } catch {
    return null
  }
}

function forgetIntent(): void {
  try {
    sessionStorage.removeItem(INTENT_KEY)
  } catch {
    // Nothing to forget.
  }
}

/** `/enter` on the wallet, carrying the intent it signs the proof over. */
export function walletEnterUrl(base: string, state: string): string {
  return `${base}/enter?campaign=${encodeURIComponent(state)}`
}

/** The proof a wallet return carries in the fragment, or null for any other page load. */
export function walletSignInReturn(hash = window.location.hash): WalletSessionProof | null {
  if (!hash.startsWith("#")) return null
  const encoded = new URLSearchParams(hash.slice(1)).get(RETURN_PARAM)
  if (!encoded) return null
  try {
    const parsed = JSON.parse(fromBase64url(encoded)) as Partial<WalletSessionProof>
    const { address, state, timestamp, signature } = parsed
    if (typeof address !== "string" || typeof state !== "string") return null
    if (typeof timestamp !== "number" || typeof signature !== "string") return null
    if (!WALLET_SESSION_STATE_RE.test(state)) return null
    return { address, state, timestamp, signature }
  } catch {
    return null
  }
}

/** Drops the proof from the address bar, so a reload or the history holds no sign-in material. */
export function stripWalletSignInReturn(): void {
  const url = new URL(window.location.href)
  const params = new URLSearchParams(url.hash.replace(/^#/, ""))
  params.delete(RETURN_PARAM)
  const hash = params.toString()
  window.history.replaceState(null, "", `${url.pathname}${url.search}${hash ? `#${hash}` : ""}`)
}

/**
 * Posts the proof for this tab's intent. Terminal answers forget the intent; a request that never
 * answered keeps it, so "Try again" posts the same proof.
 */
export async function completeWalletSignIn(
  proof: WalletSessionProof,
  { timeoutMs = WALLET_SIGN_IN_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<WalletSignInOutcome> {
  if (pendingIntent() !== proof.state) {
    forgetIntent()
    return "refused"
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let res: Response
  try {
    res = await fetch(sitePath("/api/auth/wallet-session"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(proof),
      signal: controller.signal,
    })
  } catch {
    return "failed"
  } finally {
    clearTimeout(timer)
  }
  if (res.ok) {
    forgetIntent()
    rememberCampaignSession()
    return "signed-in"
  }
  if (res.status === 404) {
    forgetIntent()
    return "unknown-account"
  }
  if (res.status >= 500) return "failed"
  forgetIntent()
  return "refused"
}
