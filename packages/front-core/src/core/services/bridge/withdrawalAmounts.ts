import { formatUnits, parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { WithdrawalRecord } from "./types"

/**
 * Gross / tip / net for an L2→L1 withdrawal, in exact base units plus display strings.
 *
 * Gross is what the burn removed from the L2 balance and what the row shows; net is what the L1
 * portal releases to the recipient, gross minus the processor tip it pays the finalizer.
 *
 * Encoding is per-field: `amount` is a human-decimal string, `rawAmount` and `processorTip` are
 * raw base-unit strings.
 */
export interface WithdrawalAmounts {
  grossAtomic: bigint
  tipAtomic: bigint
  netAtomic: bigint
  /** False before the burn is mined and on records written without a tip — hide the breakdown. */
  tipKnown: boolean
  grossDisplay: string
  tipDisplay: string
  netDisplay: string
}

type WithdrawalAmountFields = Pick<WithdrawalRecord, "amount" | "rawAmount" | "processorTip">

export function withdrawalAmounts(record: WithdrawalAmountFields): WithdrawalAmounts {
  const tipKnown = record.processorTip != null
  const tipAtomic = tipKnown ? BigInt(record.processorTip as string) : 0n

  const grossAtomic =
    record.rawAmount != null ? BigInt(record.rawAmount) : parseAmount(record.amount)

  const diff = grossAtomic - tipAtomic
  const netAtomic = diff > 0n ? diff : 0n

  return {
    grossAtomic,
    tipAtomic,
    netAtomic,
    tipKnown,
    grossDisplay: formatUnits(grossAtomic, DEFAULT_DECIMALS),
    tipDisplay: formatUnits(tipAtomic, DEFAULT_DECIMALS),
    netDisplay: formatUnits(netAtomic, DEFAULT_DECIMALS),
  }
}

/** Swap-on-withdraw view of a record: the DAI deductions ahead of the swap, the escrow's swap
 *  input, and the submit-time output estimate where recorded. */
export interface SwapWithdrawalAmounts {
  grossAtomic: bigint
  /** All DAI deductions ahead of the swap. */
  feeAtomic: bigint
  /** False until every deduction is on the record — hide the fee/estimate breakdown before that. */
  feeKnown: boolean
  /** `gross - fee`, clamped at zero — the escrow's swap input. */
  swapInputAtomic: bigint
  grossDisplay: string
  feeDisplay: string
  /** Absent when the record carries no quote, the fee is unknown, or nothing is left to swap. */
  estimate?: {
    outAtomic: bigint
    outDecimals: number
    outDisplay: string
    /** Output units per 1 DAI: the quote over the swap input. */
    rate: number
  }
}

type SwapWithdrawalAmountFields = WithdrawalAmountFields &
  Pick<
    WithdrawalRecord,
    | "swapOutput"
    | "swapRelayerTip"
    | "swapFpcFundingCut"
    | "swapEstimatedOut"
    | "swapOutputDecimals"
  >

/** Undefined for a direct withdrawal — `withdrawalAmounts` is the whole story there. */
export function swapWithdrawalAmounts(
  record: SwapWithdrawalAmountFields,
): SwapWithdrawalAmounts | undefined {
  if (record.swapOutput == null) return undefined
  const { grossAtomic, tipAtomic, tipKnown } = withdrawalAmounts(record)

  const cutKnown = record.swapFpcFundingCut != null
  const feeAtomic =
    tipAtomic +
    (cutKnown ? BigInt(record.swapFpcFundingCut as string) : 0n) +
    (record.swapRelayerTip != null ? BigInt(record.swapRelayerTip) : 0n)
  const feeKnown = tipKnown && cutKnown
  const diff = grossAtomic - feeAtomic
  const swapInputAtomic = diff > 0n ? diff : 0n

  let estimate: SwapWithdrawalAmounts["estimate"]
  if (
    feeKnown &&
    swapInputAtomic > 0n &&
    record.swapEstimatedOut != null &&
    record.swapOutputDecimals != null
  ) {
    const outAtomic = BigInt(record.swapEstimatedOut)
    const outDisplay = formatUnits(outAtomic, record.swapOutputDecimals)
    estimate = {
      outAtomic,
      outDecimals: record.swapOutputDecimals,
      outDisplay,
      rate: Number(outDisplay) / Number(formatUnits(swapInputAtomic, DEFAULT_DECIMALS)),
    }
  }

  return {
    grossAtomic,
    feeAtomic,
    feeKnown,
    swapInputAtomic,
    grossDisplay: formatUnits(grossAtomic, DEFAULT_DECIMALS),
    feeDisplay: formatUnits(feeAtomic, DEFAULT_DECIMALS),
    estimate,
  }
}

// A corrupt/legacy `amount` must not crash the detail sheet — mirror the degrade-to-zero posture
// of the deposit amounts helper.
function parseAmount(amount: string): bigint {
  try {
    return parseUnits(amount, DEFAULT_DECIMALS)
  } catch {
    return 0n
  }
}
