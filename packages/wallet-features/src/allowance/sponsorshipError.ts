import { errorCatalog } from "../errorCatalog"
import copy from "./sponsorshipError.copy"

/**
 * The flows whose batches spend the account's registered allowance, by the context their failures
 * are reported under. The voucher and registration-broadcast rails refuse with the same
 * "allowance exhausted", but their one-use allowance is not the account's and never renews.
 */
const REGISTERED_RAIL_CONTEXTS: ReadonlySet<string> = new Set([
  "contact:send",
  "paylink:create",
  "withdraw:submit",
  "deposit:resolve",
  "request-link:create",
])

/**
 * Copy for a batch the ClaimFPC could not sponsor: the account's registered allowance had no use left
 * (registered rails only), the FPC itself was out of fee juice, or network fees were above the price
 * it sponsors at (any flow). All are refused before the transaction lands, so nothing was sent.
 * Undefined for any other failure. A `link` names the front's docs page on sponsored-fee limits.
 */
export function sponsorshipErrorCopy(
  error: unknown,
  context: string,
): { title: string; message: string; link?: { label: string } } | undefined {
  for (let cause = error, depth = 0; cause != null && depth < 5; depth++) {
    const text = cause instanceof Error ? cause.message : String(cause)
    if (/insufficient fee payer balance/i.test(text)) {
      return { ...copy.paused, message: errorCatalog["sponsorship.paused"].words }
    }
    // `_assert_fee_within_max` in claim_fpc/src/main.nr.
    if (/gas settings exceed whitelist max_fee/i.test(text)) {
      const { title, link } = copy.feesTooHigh
      return {
        title,
        message: errorCatalog["sponsorship.feesTooHigh"].words,
        link: { label: link },
      }
    }
    if (REGISTERED_RAIL_CONTEXTS.has(context) && /allowance exhausted/i.test(text)) {
      return { ...copy.exhausted, message: errorCatalog["sponsorship.allowanceExhausted"].words }
    }
    cause = cause instanceof Error ? cause.cause : undefined
  }
  return undefined
}
