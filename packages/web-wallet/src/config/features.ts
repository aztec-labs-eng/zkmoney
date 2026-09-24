/**
 * Feature switches. A switch that is off in every distributed build is checked in as a literal
 * rather than read from the build environment, so an inherited VITE_ value cannot turn it back on.
 */

/**
 * Email-locked paylinks in product UI: creating one, sharing one from history, claiming one into
 * the wallet or to Ethereum, and signing up on one. Off (QA standup, 2026-09-22): a sender could
 * lock a link to any address with no warning that the claim needs a Google account for exactly
 * that address, and the proof cache mis-reported a good sign-in as a mismatch. The implementations
 * stay in source behind `features/paylink/paylinkUiPolicy.ts`; history, status, reconciliation
 * and the creator's refunds keep working for existing email links. Tests that exercise the
 * retained email paths mock this module.
 */
export const emailPaylinksEnabled = false
