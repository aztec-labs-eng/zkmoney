import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { SipaDeposit } from "../../../engine/deposits/sipaDeposits"
import { rescale } from "../../../utils/rescale"

export interface DepositAmounts {
  grossAtomic: bigint
  netAtomic: bigint
  feeAtomic: bigint
  feeKnown: boolean
  grossDisplay: string
  netDisplay: string
  feeDisplay: string
}

type DepositAmountFields = Pick<SipaDeposit, "amountAtomic" | "tokenDecimals" | "netAmount" | "fee">

export function depositAmounts(
  record: DepositAmountFields,
  decimals: number = DEFAULT_DECIMALS,
): DepositAmounts {
  const feeKnown = record.fee != null
  const feeAtomic = feeKnown ? BigInt(record.fee as string) : 0n

  const grossAtomic =
    record.netAmount != null
      ? BigInt(record.netAmount) + feeAtomic
      : rescale(BigInt(record.amountAtomic), record.tokenDecimals ?? decimals, decimals)

  const diff = grossAtomic - feeAtomic
  const netAtomic = record.netAmount != null ? BigInt(record.netAmount) : diff > 0n ? diff : 0n

  return {
    grossAtomic,
    netAtomic,
    feeAtomic,
    feeKnown,
    grossDisplay: formatUnits(grossAtomic, decimals),
    netDisplay: formatUnits(netAtomic, decimals),
    feeDisplay: formatUnits(feeAtomic, decimals),
  }
}
