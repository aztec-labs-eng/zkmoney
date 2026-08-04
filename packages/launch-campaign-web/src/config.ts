/** Canonical referral domain (ULT-566). Older mockups show other domains; those are superseded. */
export const INVITE_ORIGIN = "https://invite.zk.money"

/** The user-facing referral link for `handle`. */
export function referralLink(handle: string): string {
  return `${INVITE_ORIGIN}/?${handle}`
}

export const TAG_SUFFIX = ".zk.money"

/** The payment tag `handle` maps to. */
export function paymentTag(handle: string): string {
  return `${handle}${TAG_SUFFIX}`
}

/**
 * Where "Join waitlist with X" sends the user. The real X OAuth authorize URL needs a client
 * id and a server-side callback, neither of which exists yet, so this points at the mock
 * consent step the dev harness serves in its place.
 */
export const X_OAUTH_URL = import.meta.env.VITE_X_OAUTH_URL ?? null
