import type { Address } from "viem"
import { fixedAmountLimits, type FixedAmountLimits } from "../../core/services/limits/addressLimits"
import { NOMINAL_USD_VALUATION } from "../../core/services/limits/amountLimits"

/**
 * Which per-deposit limit a registration ask is over, if any. The token is the portal token the
 * ask is quoted in. Figures not read yet leave their check open rather than failing it.
 */
export function registrationOverLimit(input: {
  token?: Address
  chainId?: number
  decimals: number
  askAtomic?: bigint
  scheduleFeeAtomic?: bigint
  txAmountCap?: bigint
}): FixedAmountLimits["over"] {
  const { token, chainId, decimals, askAtomic, scheduleFeeAtomic, txAmountCap } = input
  // The ask is in the fee token, which the table always accepts.
  const valuation = token && chainId !== undefined ? NOMINAL_USD_VALUATION : undefined
  return fixedAmountLimits(
    { kind: "registration", decimals, askAtomic, scheduleFeeAtomic, txAmountCap },
    valuation,
  )?.over
}
