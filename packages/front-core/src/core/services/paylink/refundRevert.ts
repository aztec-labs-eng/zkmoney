// Interim backstop until the claim-reconciliation PR makes `isClaimed`
// authoritative: claim/refund/cancel all consume the SAME paylink nullifier, so
// refunding an already-claimed-or-refunded paylink reverts with a
// nullifier-already-spent error. Map only that revert to a friendly message;
// fee/network errors must fall through to generic handling.
//
// The exact revert string must be confirmed on sandbox.

export const PAYLINK_ALREADY_SPENT_MESSAGE = "This paylink has already been claimed or refunded."

const ALREADY_SPENT_PATTERNS = [
  "existing nullifier",
  "nullifier already exists",
  "duplicate nullifier",
  "already nullified",
  "note has been nullified",
]

/** True when `error`'s message looks like a nullifier-already-spent revert. */
export function isPaylinkAlreadySpentRevert(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error ?? "")).toLowerCase()
  return ALREADY_SPENT_PATTERNS.some((p) => msg.includes(p))
}
