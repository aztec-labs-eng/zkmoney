import { CAMPAIGN_SESSION_PREIMAGE_PREFIX } from "@obsidion/core/constants"

/**
 * What the wallet personal-signs with the bootstrap key to open a campaign session for it
 * (`POST /api/auth/wallet-session`). `state` is the intent the campaign minted before handing over,
 * so the proof answers one sign-in and is refused a second time. The wallet builds the same bytes.
 */
export function walletSessionPreimage(address: string, state: string, timestamp: number): string {
  return `${CAMPAIGN_SESSION_PREIMAGE_PREFIX}${address.toLowerCase()}:${state}:${timestamp}`
}

/** base64url of at least 16 random bytes. */
export const WALLET_SESSION_STATE_RE = /^[A-Za-z0-9_-]{22,128}$/

/** Bounds replay of an intercepted proof; generous enough for client clock drift. */
export const WALLET_SESSION_MAX_SKEW_SECONDS = 300
