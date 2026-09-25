/**
 * The ClaimFPC refuses a batch with "allowance exhausted" when the rail's note has no use left and
 * cannot renew at the batch's anchor. The refusal happens while the transaction is built, so it was
 * never sent.
 */
export function sponsorshipErrorCopy(
  error: unknown,
): { title: string; message: string } | undefined {
  for (let cause = error, depth = 0; cause != null && depth < 5; depth++) {
    const text = cause instanceof Error ? cause.message : String(cause)
    if (/allowance exhausted/i.test(text)) {
      return {
        title: "No sponsored transactions left",
        message:
          "This account has used its sponsored transactions, so this transaction was not sent. " +
          "Settings > Sponsored transactions shows when a new allowance becomes available.",
      }
    }
    cause = cause instanceof Error ? cause.cause : undefined
  }
  return undefined
}
