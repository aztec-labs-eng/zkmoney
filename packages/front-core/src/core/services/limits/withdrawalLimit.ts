/**
 * The most a withdrawal or a Savings move out takes within front-core's per-withdrawal limit.
 * `txAmountCap` is the source portal's `TX_AMOUNT_CAP()`, undefined until read.
 */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  NOMINAL_USD_VALUATION,
  checkProtocolCeiling,
  withdrawalMax,
  type WithdrawalLimitProblem,
} from "./amountLimits"

/**
 * A Savings move out's limit: the network's maximum per burn, on the shares it burns. The dollar
 * limit is Main's withdrawals' and does not apply.
 */
export function sharesBurnLimitProblem(
  sharesAtomic: bigint,
  txAmountCap: bigint | undefined,
): WithdrawalLimitProblem | undefined {
  return checkProtocolCeiling(sharesAtomic, txAmountCap) === "over" ? "protocol" : undefined
}

/** The most shares one move out burns. */
export const sharesBurnMax = (shares: bigint, txAmountCap: bigint | undefined): bigint =>
  txAmountCap !== undefined && shares > txAmountCap ? txAmountCap : shares

/**
 * The most a withdrawal of `spendableAtomic` takes within Main's limits: the whole balance when it
 * fits, else the limit, to the cent. Undefined when the token cannot be valued.
 */
export function withdrawalMaxAtomic(
  spendableAtomic: bigint,
  txAmountCap: bigint | undefined,
  decimals = DEFAULT_DECIMALS,
): bigint | undefined {
  const max = withdrawalMax({
    spendableAtomic,
    decimals,
    valuation: NOMINAL_USD_VALUATION,
    txAmountCap,
  })
  if (max.status !== "available") return undefined
  return max.bound === "balance" ? spendableAtomic : max.atomic
}
