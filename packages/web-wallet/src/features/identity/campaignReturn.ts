import { CAMPAIGN_WALLET_SIGN_IN_MARKER } from "@obsidion/core/constants"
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

/** A challenge unanswered by then is treated like an unreachable campaign. */
const CHALLENGE_TIMEOUT_MS = 15_000

/**
 * Where the wallet sends a reservation owner back to the waitlist, signed in there. The campaign's
 * session is a cookie only its origin can set, and its screens (eligibility, invites, reminders)
 * are the reservation's own; the wallet, holding the bootstrap key after its passkey sign-in, signs
 * the SIWE message the campaign challenges it with and hands the signature over in the fragment,
 * which reaches no server and no referrer. Throws when the campaign cannot be asked or answers
 * with anything but a sign-in in this key's name.
 */
export async function campaignSignInUrl(
  bootstrap: Pick<PrivateKeyAccount, "address" | "signMessage">,
): Promise<string> {
  const base = campaignBase()
  if (!base) throw new Error("No campaign is configured")
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), CHALLENGE_TIMEOUT_MS)
  let message: string
  try {
    const res = await fetch(`${base}/api/session/challenge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: bootstrap.address }),
      signal: abort.signal,
    })
    if (!res.ok) throw new Error(`campaign challenge answered ${res.status}`)
    const body = (await res.json()) as { message?: unknown }
    if (typeof body.message !== "string") throw new Error("campaign challenge carried no message")
    message = body.message
  } finally {
    clearTimeout(timer)
  }
  // The key signs a sign-in in its own name and nothing else the wire could carry.
  const [first, second] = message.split("\n")
  if (
    !first?.endsWith(" wants you to sign in with your Ethereum account:") ||
    second?.toLowerCase() !== bootstrap.address.toLowerCase()
  ) {
    throw new Error("campaign challenge is not a sign-in for this key")
  }
  const signature = await bootstrap.signMessage({ message })
  const proof = new URLSearchParams({
    [CAMPAIGN_WALLET_SIGN_IN_MARKER]: "1",
    address: bootstrap.address,
    message,
    signature,
  })
  return `${base}/#${proof}`
}
