import { CAMPAIGN_SESSION_PREIMAGE_PREFIX } from "@obsidion/core/constants"
import type { PrivateKeyAccount } from "viem/accounts"
import { getConfig } from "../../config/env"

function campaignBase(): string {
  return getConfig().campaignUrl.replace(/\/$/, "")
}

/**
 * Where the wallet sends someone on their way out. The campaign keeps its own session in a cookie
 * only that origin can clear, so the URL names the sign-out it has to perform on arrival: landing
 * there still signed in is what makes leaving the wallet look like it did not work. Empty when no
 * campaign is configured (a local pair, a self-hosted wallet, the e2e), leaving the caller its own
 * route.
 */
export function campaignSignedOutUrl(): string {
  const base = campaignBase()
  return base ? `${base}/?signedout=1` : ""
}

/** base64url of at least 16 random bytes: the campaign's intent for the sign-in it opened here. */
const CAMPAIGN_STATE_RE = /^[A-Za-z0-9_-]{22,128}$/

/**
 * The intent a campaign sign-in arrives with (`/enter?campaign=<state>`), or undefined for any
 * other visit. It is the campaign's own token, echoed back inside the proof; anything else on the
 * URL is ignored.
 */
export function campaignSignInState(params: URLSearchParams): string | undefined {
  const state = params.get("campaign")
  return state && CAMPAIGN_STATE_RE.test(state) ? state : undefined
}

/** Replicates launch-campaign-web/lib/walletSession.ts byte-for-byte. */
export function campaignSessionPreimage(address: string, state: string, timestamp: number): string {
  return `${CAMPAIGN_SESSION_PREIMAGE_PREFIX}${address.toLowerCase()}:${state}:${timestamp}`
}

/**
 * Where a campaign sign-in returns for a nameless account: the campaign's page, carrying in the
 * fragment (never sent to a server) the bootstrap key's proof over the campaign's intent. The
 * campaign posts it from its own origin and opens the session this wallet cannot. Empty when no
 * campaign is configured.
 */
export async function campaignSignedInUrl(
  bootstrap: Pick<PrivateKeyAccount, "address" | "signMessage">,
  state: string,
): Promise<string> {
  const base = campaignBase()
  if (!base) return ""
  const timestamp = Math.floor(Date.now() / 1000)
  const signature = await bootstrap.signMessage({
    message: campaignSessionPreimage(bootstrap.address, state, timestamp),
  })
  const proof = JSON.stringify({ address: bootstrap.address, state, timestamp, signature })
  const encoded = btoa(proof).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  return `${base}/#signin=${encoded}`
}
