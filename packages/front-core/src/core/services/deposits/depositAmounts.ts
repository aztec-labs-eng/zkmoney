import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { SipaDeposit } from "../../../engine/deposits/sipaDeposits"
import { rescale } from "../../../utils/rescale"

/**
 * Gross / net / fee for a SIPA deposit, in exact base units plus 2dp-safe
 * display strings. The fee is everything the deposit does not credit. Net is
 * what credits the L2 balance (gross − fee); the entry screen
 * shows the send amount (gross) while the detail/list show net.
 *
 * `amountAtomic` is gross until a sweep is seen and net after, so gross comes
 * from the authoritative `netAmount + fee` once the sweep is known and from
 * `amountAtomic` only before it, rescaled from the funding token's decimals.
 */
export interface DepositAmounts {
  grossAtomic: bigint
  netAtomic: bigint
  feeAtomic: bigint
  /** False for legacy/pre-sweep records with no persisted fee — hide the breakdown. */
  feeKnown: boolean
  grossDisplay: string
  netDisplay: string
  feeDisplay: string
}

type DepositAmountFields = Pick<SipaDeposit, "amountAtomic" | "tokenDecimals" | "netAmount" | "fee">

/** `decimals`: the row token's, which `netAmount` and `fee` are in; 18 where the caller cannot name the row. */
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
