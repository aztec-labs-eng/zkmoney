/** Canonical referral domain (ULT-566). Older mockups show other domains; those are superseded. */
export const INVITE_ORIGIN = "https://invite.zk.money"

/** The referral link for `handle`, for sharing and copying. */
export function referralLink(handle: string): string {
  return `${INVITE_ORIGIN}/?${handle}`
}

/** The referral link as shown on screen, which drops the scheme. */
export function referralLinkLabel(handle: string): string {
  return referralLink(handle).replace(/^https?:\/\//, "")
}

export const TAG_SUFFIX = ".zk.money"

/** The payment tag `handle` maps to. */
export function paymentTag(handle: string): string {
  return `${handle}${TAG_SUFFIX}`
}

/**
 * Where "Join waitlist with X" sends the user, when set. Real X OAuth needs a client id and a
 * server-side callback that returns the handle; until those exist this is unset and the CTA hops
 * straight to the post-signup screen instead.
 */
export const X_OAUTH_URL = import.meta.env.VITE_X_OAUTH_URL ?? null
