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

// A corrupt/legacy `amount` must not crash the detail sheet — mirror the degrade-to-zero posture
// of the deposit amounts helper.
function parseAmount(amount: string): bigint {
  try {
    return parseUnits(amount, DEFAULT_DECIMALS)
  } catch {
    return 0n
  }
}
