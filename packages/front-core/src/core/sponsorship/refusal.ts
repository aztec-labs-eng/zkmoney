import type { ErrorCode } from "@obsidion/core/errors"

/** Why the ClaimFPC refused to sponsor a batch. Each is refused before the transaction lands. */
export type SponsorshipRefusal = Extract<
  ErrorCode,
  "sponsorship.paused" | "sponsorship.feesTooHigh" | "sponsorship.allowanceExhausted"
>

/**
 * Why the ClaimFPC refused a batch, read off its refusal anywhere in the cause chain: the FPC itself
 * was out of fee juice, network fees were above the price it sponsors at, or the payer's allowance
 * had no use left. Undefined for any other failure. `ownAllowance` says whether the batch spends
 * the account's registered allowance: the voucher and registration-broadcast rails refuse with the
 * same "allowance exhausted", but their one-use allowance is not the account's and never renews.
 */
export function sponsorshipRefusal(
  error: unknown,
  ownAllowance: boolean,
): SponsorshipRefusal | undefined {
  for (let cause = error, depth = 0; cause != null && depth < 5; depth++) {
    const text = cause instanceof Error ? cause.message : String(cause)
    if (/insufficient fee payer balance/i.test(text)) return "sponsorship.paused"
    // `_assert_fee_within_max` in claim_fpc/src/main.nr.
    if (/gas settings exceed whitelist max_fee/i.test(text)) return "sponsorship.feesTooHigh"
    if (ownAllowance && /allowance exhausted/i.test(text)) return "sponsorship.allowanceExhausted"
    cause = cause instanceof Error ? cause.cause : undefined
  }
  return undefined
}
