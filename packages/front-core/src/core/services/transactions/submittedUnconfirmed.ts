/** Stored error of a failed row whose tx may have been sent but could not be confirmed. */
export const SUBMITTED_UNCONFIRMED_ERROR =
  "This transaction may have been sent, but it couldn't be confirmed."

/** A failed row whose tx may still land, so it must never be offered as a retry. */
export function isSubmittedUnconfirmed(tx: { status?: string; error?: string }): boolean {
  return tx.status === "failed" && tx.error === SUBMITTED_UNCONFIRMED_ERROR
}

/**
 * Stored error of a possibly-sent claim the chain is past taking. Replaces the marker above, which
 * is what lets the link be claimed again — a repeat spends the escrow's one nullifier and reverts
 * if the first claim did land, so being wrong here costs a proof and nothing else. Deliberately not
 * written to a send: nothing makes a second payment revert.
 */
export const EXPIRED_UNCONFIRMED_ERROR =
  "This transaction was never picked up by the network, so it can't have gone through."
