/**
 * Feature switches read from the build environment. Each defaults to off and is turned on with the
 * string "true", the convention the other VITE_ flags follow.
 */

/**
 * Email-locked paylinks: the sender's "Protect payment" option. Off by default (QA standup,
 * 2026-09-22): a sender could lock a link to any address with no warning that the claim needs a Google
 * account for exactly that address, and the proof cache mis-reported a good sign-in as a mismatch.
 * Existing email links still claim; only creating new ones is hidden. The e2e build turns it on.
 */
export const emailLockedLinksEnabled = import.meta.env.VITE_EMAIL_LOCKED_LINKS === "true"
