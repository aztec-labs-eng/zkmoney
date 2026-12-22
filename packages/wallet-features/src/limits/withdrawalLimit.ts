// hermes-check: skipped until S9 -- ZKM-2271
import type { ErrorCode } from "@obsidion/core/errors"
import { WalletError } from "@obsidion/core/errors"
import { DEFAULT_DECIMALS, PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import {
  NOMINAL_USD_VALUATION,
  checkProtocolCeiling,
  withdrawalLimits,
  withdrawalMax,
} from "@obsidion/front-core/headless"
import { formatPublicLimit, type LimitProblem } from "./publicLimitWords"

export function withdrawalLimitProblem(
  debitAtomic: bigint,
  txAmountCap: bigint | undefined,
  decimals = DEFAULT_DECIMALS,
): LimitProblem | undefined {
  const limits = withdrawalLimits({
    debitAtomic,
    decimals,
    valuation: NOMINAL_USD_VALUATION,
    txAmountCap,
  })
  if (limits.publicLimit === "valuation-unavailable") return "valuation"
  if (limits.publicLimit === "over") return "public"
  if (limits.protocolCeiling === "over") return "protocol"
  return undefined
}

const LIMIT_REFUSALS = {
  withdrawal: {
    valuation: "withdraw.limitUnvalued",
    public: "withdraw.overPublicLimit",
    protocol: "withdraw.overNetworkMax",
  },
  link: {
    valuation: "paylink.limitUnvalued",
    public: "paylink.overPublicLimit",
    protocol: "paylink.overNetworkMax",
  },
} as const satisfies Record<"withdrawal" | "link", Record<LimitProblem, ErrorCode>>

export function withdrawalLimitRefusal(
  problem: LimitProblem,
  subject: "withdrawal" | "link" = "withdrawal",
): WalletError {
  return new WalletError(LIMIT_REFUSALS[subject][problem], undefined, {
    data: { limit: formatPublicLimit() },
  })
}

export function assertWithinWithdrawalLimit(
  debitAtomic: bigint,
  txAmountCap: bigint,
  subject?: "withdrawal" | "link",
  decimals?: number,
): void {
  const problem = withdrawalLimitProblem(debitAtomic, txAmountCap, decimals)
  if (problem) throw withdrawalLimitRefusal(problem, subject)
}

export function sendLimitError(
  amountAtomic: bigint,
  decimals = DEFAULT_DECIMALS,
): string | undefined {
  if (amountAtomic <= BigInt(PUBLIC_TX_LIMIT_USD) * 10n ** BigInt(decimals)) return undefined
  return `Over the ${formatPublicLimit()} limit per send`
}

export function sharesBurnLimitProblem(
  sharesAtomic: bigint,
  txAmountCap: bigint | undefined,
): LimitProblem | undefined {
  return checkProtocolCeiling(sharesAtomic, txAmountCap) === "over" ? "protocol" : undefined
}

export const sharesBurnMax = (shares: bigint, txAmountCap: bigint | undefined): bigint =>
  txAmountCap !== undefined && shares > txAmountCap ? txAmountCap : shares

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
