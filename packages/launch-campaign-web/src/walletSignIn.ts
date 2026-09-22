// Arriving signed in. Sign-in is the wallet's: it asserts the passkey and holds the bootstrap key.
// The campaign's session is still a cookie only this origin can set, so the wallet hands back the
// SIWE message this API challenged it with (`POST /api/session/challenge`) and its signature, in
// the URL fragment (never sent to a server, never in a referrer), and this page turns them into the
// session through Better Auth's own verify.

import { CAMPAIGN_WALLET_SIGN_IN_MARKER } from "@obsidion/core/constants"
import { rememberCampaignSession } from "./registration/campaignSession"
import { CAMPAIGN_SIWE_CHAIN_ID } from "./registration/siweMessage"
import { setJoined } from "./mocks"

/** A verify unanswered by then counts as failed, so the page never waits on it blank. */
export const SIGN_IN_TIMEOUT_MS = 10_000

export interface WalletSignInProof {
  /** The bootstrap EOA the message names, and the session's siwe wallet address. */
  address: string
  /** The challenged SIWE message, verbatim. */
  message: string
  /** EIP-191 personal-sign over `message`, hex. */
  signature: string
}

/** "expired" is the nonce refused: used already, or past its life. A fresh challenge is the way on. */
export type WalletSignInOutcome = "done" | "expired" | "failed"

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/
const SIGNATURE_RE = /^0x[0-9a-fA-F]{130}$/

/** The proof the wallet put in the fragment, or null when the fragment carries none that parses. */
export function readWalletSignIn(hash = window.location.hash): WalletSignInProof | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""))
  if (params.get(CAMPAIGN_WALLET_SIGN_IN_MARKER) !== "1") return null
  const address = params.get("address") ?? ""
  const message = params.get("message") ?? ""
  const signature = params.get("signature") ?? ""
  if (!ADDRESS_RE.test(address) || !SIGNATURE_RE.test(signature) || !message) return null
  return { address, message, signature }
}

/** Drops the fragment from the URL and the history entry, before anything else can read it. */
export function stripWalletSignIn(): void {
  if (!window.location.hash) return
  const url = new URL(window.location.href)
  url.hash = ""
  window.history.replaceState(null, "", `${url.pathname}${url.search}`)
}

export async function completeWalletSignIn(
  proof: WalletSignInProof,
  { timeoutMs = SIGN_IN_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<WalletSignInOutcome> {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), timeoutMs)
  try {
    const res = await fetch("/api/auth/siwe/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: proof.message,
        signature: proof.signature,
        walletAddress: proof.address,
        chainId: CAMPAIGN_SIWE_CHAIN_ID,
      }),
      signal: abort.signal,
    })
    if (res.status === 401) return "expired"
    if (!res.ok) return "failed"
    rememberCampaignSession()
    setJoined(true)
    return "done"
  } catch {
    return "failed"
  } finally {
    clearTimeout(timer)
  }
}
