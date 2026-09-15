/** Stored error of a failed row whose tx may have been sent but could not be confirmed. */
export const SUBMITTED_UNCONFIRMED_ERROR =
  "This transaction may have been sent, but it couldn't be confirmed."

/** A failed row whose tx may still land, so it must never be offered as a retry. */
export function isSubmittedUnconfirmed(tx: { status?: string; error?: string }): boolean {
  return tx.status === "failed" && tx.error === SUBMITTED_UNCONFIRMED_ERROR
}
