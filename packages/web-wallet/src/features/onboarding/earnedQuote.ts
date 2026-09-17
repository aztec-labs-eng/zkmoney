import { REGISTRATION_EARNED_DEPOSIT_TOTAL } from "@obsidion/core/constants"

export const EARNED_QUOTE_ERROR =
  "Your earned tag price has not been confirmed yet. Return to the campaign to sync your eligibility, then try again."

/** A campaign hint may refuse a paid quote; it can never authorize a discount. */
export function assertEarnedQuote(
  terms: { reduced?: boolean; fee: string; minDeposit: string } | undefined,
): void {
  if (
    !terms?.reduced ||
    BigInt(terms.fee) + BigInt(terms.minDeposit) !== REGISTRATION_EARNED_DEPOSIT_TOTAL
  ) {
    throw new Error(EARNED_QUOTE_ERROR)
  }
}
