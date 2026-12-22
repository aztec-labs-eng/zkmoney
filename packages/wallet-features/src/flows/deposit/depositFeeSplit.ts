import {
  depositAmounts,
  isFirstSipaPayment,
  tagPriceOf,
  type SipaDeposit,
} from "@obsidion/front-core/headless"

export interface DepositFeeSplit {
  tagPrice: bigint
  fee: bigint
}

export function selectDepositFeeSplit(
  record: SipaDeposit,
  registrationTag: string | undefined,
): DepositFeeSplit | undefined {
  const { feeKnown, feeAtomic } = depositAmounts(record)
  if (!feeKnown) return undefined
  const tagPrice = registrationTag && isFirstSipaPayment(record) ? tagPriceOf(record) : 0n
  return { tagPrice, fee: feeAtomic - tagPrice }
}
