import type { ErrorCode } from "@obsidion/core/errors"
import copy from "./sponsorshipError.copy"

/**
 * The flows whose batches spend the account's registered allowance, by the context their failures
 * are reported under. The voucher and registration-broadcast rails refuse with the same
 * "allowance exhausted", but their one-use allowance is not the account's and never renews.
 */
// eslint-disable-next-line no-restricted-syntax -- ZKM-1778
const REGISTERED_RAIL_CONTEXTS = new Set([
  "contact:send",
  "paylink:create",
  "withdraw:submit",
  "deposit:resolve",
  "request-link:create",
])

/** Why the ClaimFPC refused to sponsor a batch. */
export type SponsorshipRefusalCode = Extract<
  ErrorCode,
  "sponsorship.paused" | "sponsorship.feesTooHigh" | "sponsorship.allowanceExhausted"
>

/**
 * The code for a batch the ClaimFPC could not sponsor: the account's registered allowance had no use
 * left (registered rails only), the FPC itself was out of fee juice, or network fees were above the
 * price it sponsors at (any flow). All are refused before the transaction lands, so nothing was sent.
 * Undefined for any other failure.
 */
export function sponsorshipErrorCode(
  error: unknown,
  context: string,
): SponsorshipRefusalCode | undefined {
  for (let cause = error, depth = 0; cause != null && depth < 5; depth++) {
    const text = cause instanceof Error ? cause.message : String(cause)
    if (/insufficient fee payer balance/i.test(text)) return "sponsorship.paused"
    // `_assert_fee_within_max` in claim_fpc/src/main.nr.
    if (/gas settings exceed whitelist max_fee/i.test(text)) return "sponsorship.feesTooHigh"
    if (REGISTERED_RAIL_CONTEXTS.has(context) && /allowance exhausted/i.test(text)) {
      return "sponsorship.allowanceExhausted"
    }
    cause = cause instanceof Error ? cause.cause : undefined
  }
  return undefined
}

/**
 * Copy for a batch the ClaimFPC could not sponsor, by its {@link sponsorshipErrorCode}. Undefined for
 * any other failure. A `link` names the front's docs page on sponsored-fee limits.
 */
export function sponsorshipErrorCopy(
  error: unknown,
  context: string,
): { title: string; message: string; link?: { label: string } } | undefined {
  switch (sponsorshipErrorCode(error, context)) {
    case "sponsorship.paused":
      return { ...copy.paused }
    case "sponsorship.feesTooHigh": {
      const { title, message, link } = copy.feesTooHigh
      return { title, message, link: { label: link } }
    }
    case "sponsorship.allowanceExhausted":
      return { ...copy.exhausted }
    case undefined:
      return undefined
  }
}
