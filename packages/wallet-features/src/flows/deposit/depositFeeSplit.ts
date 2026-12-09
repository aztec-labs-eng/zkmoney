/** The fee a deposit's detail lists, with a registration's tag price taken out of it. */
import {
  depositAmounts,
  isFirstSipaPayment,
  tagPriceOf,
  type SipaDeposit,
} from "@obsidion/front-core/headless"

/** A deposit's fee in base units: the tag price its registration paid, and the fee left. */
export interface DepositFeeSplit {
  /** Zero for any payment but the first one to a registration's address. */
  tagPrice: bigint
  fee: bigint
}

/**
 * The fee split of a deposit that registered `registrationTag`, or of any other deposit, or
 * nothing while its fee is unknown. The tag's price came out of the address's first payment.
 */
export function selectDepositFeeSplit(
  record: SipaDeposit,
  registrationTag: string | undefined,
): DepositFeeSplit | undefined {
  const { feeKnown, feeAtomic } = depositAmounts(record)
  if (!feeKnown) return undefined
  const tagPrice = registrationTag && isFirstSipaPayment(record) ? tagPriceOf(record) : 0n
  return { tagPrice, fee: feeAtomic - tagPrice }
}
