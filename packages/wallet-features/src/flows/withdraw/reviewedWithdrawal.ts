/**
 * A direct withdrawal as its review showed it: DAI from Main to an Ethereum address, with no gas
 * share. The send plans it again on what it read itself, and goes out only as the same withdrawal.
 */
import { isAddressEqual, type Address } from "viem"
import { messagePlan, type MessagePlan, type MessageTerms } from "../../limits/withdrawalMessages"

/** What a direct withdrawal settles through, and what it pays. */
export interface DirectTerms extends Pick<MessageTerms, "withdrawalFee" | "withdrawalRelayerTip"> {
  /** The portal that releases it, which names the deployment. */
  portal: Address
  /** The executor every message pays. */
  executor: Address
  /** The transaction's one tip, zero at Standard. */
  proverTip: bigint
}

/** `terms`, and the messages they split the debit into, in the order they are sent. */
export interface ReviewedWithdrawal extends MessagePlan {
  terms: DirectTerms
}

/** The plan of `debitAtomic` on `terms`; undefined when one transaction cannot carry it for them. */
export function planDirectWithdrawal(
  debitAtomic: bigint,
  terms: DirectTerms,
  bounds: Pick<MessageTerms, "txAmountCap" | "capacity">,
): ReviewedWithdrawal | undefined {
  const plan = messagePlan(debitAtomic, { ...terms, ...bounds }, terms.proverTip)
  return plan && { ...plan, terms }
}

/** Whether both settle through the same contracts, pay the same terms and send the same messages. */
export function sameWithdrawal(a: ReviewedWithdrawal, b: ReviewedWithdrawal): boolean {
  return (
    isAddressEqual(a.terms.portal, b.terms.portal) &&
    isAddressEqual(a.terms.executor, b.terms.executor) &&
    a.terms.withdrawalFee === b.terms.withdrawalFee &&
    a.terms.withdrawalRelayerTip === b.terms.withdrawalRelayerTip &&
    a.terms.proverTip === b.terms.proverTip &&
    a.messages.length === b.messages.length &&
    a.messages.every(({ amountAtomic, proverTipAtomic }, i) => {
      const other = b.messages[i]
      return amountAtomic === other?.amountAtomic && proverTipAtomic === other.proverTipAtomic
    })
  )
}
