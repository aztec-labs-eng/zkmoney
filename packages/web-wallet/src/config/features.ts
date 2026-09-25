/**
 * Feature switches. Each is a checked-in literal, not a VITE_ input, so no inherited build
 * environment can turn one on.
 */

/**
 * Email-locked paylinks. Off (QA standup, 2026-09-22): a sender could lock a link to any address with
 * no warning that the claim needs a Google account for exactly that address, and the proof cache
 * mis-reported a good sign-in as a mismatch. Off hides the "Protect payment" option, and
 * `sponsoredPaylink.ts` refuses an email lock at creation and an email link at decode.
 */
export const emailLockedLinksEnabled: boolean = false
