import { WalletError } from "@obsidion/core/errors"
import { floorExceedsAsk, termsUnpriced, type AskRules } from "./registrationAsk"

/**
 * A campaign hint may refuse a paid quote; it can never authorize a discount. The signature is the
 * authority. Throws `registration.earnedUnconfirmed` for a quote that is not the earned one.
 */
export function assertEarnedQuote(
  rules: AskRules,
  terms: { reduced?: boolean; fee: string; minDeposit: string } | undefined,
): void {
  if (
    terms?.reduced !== true ||
    termsUnpriced(terms) ||
    floorExceedsAsk(rules, { min: BigInt(terms.minDeposit), fee: BigInt(terms.fee) }, "earned_tag")
  )
    throw new WalletError("registration.earnedUnconfirmed")
}
