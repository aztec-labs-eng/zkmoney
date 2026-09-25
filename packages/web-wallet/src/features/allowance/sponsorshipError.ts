/**
 * The flows whose batches spend the account's registered allowance, by the context their failures
 * are reported under. The voucher and registration-broadcast rails refuse with the same
 * "allowance exhausted", but their one-use allowance is not the account's and never renews.
 */
const REGISTERED_RAIL_CONTEXTS = new Set([
  "contact:send",
  "paylink:create",
  "withdraw:submit",
  "deposit:resolve",
  "request-link:create",
])

/**
 * Copy for a registered-rail batch the ClaimFPC refused because the note had no use left and could
 * not renew at the batch's anchor. The refusal happens while the transaction is built, so it was
 * never sent. Undefined for any other failure or flow.
 */
export function sponsorshipErrorCopy(
  error: unknown,
  context: string,
): { title: string; message: string } | undefined {
  if (!REGISTERED_RAIL_CONTEXTS.has(context)) return undefined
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
