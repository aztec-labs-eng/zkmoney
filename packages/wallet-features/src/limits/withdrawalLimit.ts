// hermes-check: skipped until S9 -- ZKM-2271
/**
 * The per-withdrawal limit as the sheets and the gateways apply it: each burn counts what it spends,
 * fees included, at the nominal $1 valuation of the settlement token. `txAmountCap` is the source
 * portal's `TX_AMOUNT_CAP()`; a sheet passes undefined until it is read, and the gateway checks the
 * read cap before anything is signed.
 */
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

/** The first limit a burn of `debitAtomic` breaks; undefined when it fits. */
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

/** Each limit's refusal: a withdrawal from the balance, or a link's whole escrow sent to Ethereum. */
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

/** Why a burn is refused, with the public limit its words name. */
export function withdrawalLimitRefusal(
  problem: LimitProblem,
  subject: "withdrawal" | "link" = "withdrawal",
): WalletError {
  return new WalletError(LIMIT_REFUSALS[subject][problem], undefined, {
    data: { limit: formatPublicLimit() },
  })
}

/** Throws the refusal for a burn over the limit. Gateways call it before anything is signed or recorded. */
export function assertWithinWithdrawalLimit(
  debitAtomic: bigint,
  txAmountCap: bigint,
  subject?: "withdrawal" | "link",
  decimals?: number,
): void {
  const problem = withdrawalLimitProblem(debitAtomic, txAmountCap, decimals)
  if (problem) throw withdrawalLimitRefusal(problem, subject)
}

/** Why a send can't go, or undefined. */
export function sendLimitError(
  amountAtomic: bigint,
  decimals = DEFAULT_DECIMALS,
): string | undefined {
  if (amountAtomic <= BigInt(PUBLIC_TX_LIMIT_USD) * 10n ** BigInt(decimals)) return undefined
  return `Over the ${formatPublicLimit()} limit per send`
}

/**
 * A Savings move out's limit: the network's maximum per burn, on the shares it burns. The dollar
 * limit is Main's withdrawals' and does not apply.
 */
export function sharesBurnLimitProblem(
  sharesAtomic: bigint,
  txAmountCap: bigint | undefined,
): LimitProblem | undefined {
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
