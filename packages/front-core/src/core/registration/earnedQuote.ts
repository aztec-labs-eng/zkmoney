import { WalletError } from "@obsidion/core/errors"
import { floorExceedsAsk, termsUnpriced, type RegistrationAsks } from "./registrationAsk"

/**
 * A campaign hint may refuse a paid quote; it can never authorize a discount. The signature is the
 * authority. Throws `registration.earnedUnconfirmed` for a quote that is not the earned one.
 */
export function assertEarnedQuote(
  terms: { reduced?: boolean; fee: string; minDeposit: string } | undefined,
  asks: RegistrationAsks,
): void {
  if (
    terms?.reduced !== true ||
    termsUnpriced(terms) ||
    floorExceedsAsk({ min: BigInt(terms.minDeposit), fee: BigInt(terms.fee) }, "earned_tag", asks)
  )
    throw new WalletError("registration.earnedUnconfirmed")
}
