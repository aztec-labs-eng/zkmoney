// hermes-check: skipped until S9 -- ZKM-2271
/**
 * The per-withdrawal limit as the sheets and the gateways apply it: each burn counts what it spends,
 * fees included, at the nominal $1 valuation of the settlement token. `txAmountCap` is the source
 * portal's `TX_AMOUNT_CAP()`; a sheet passes undefined until it is read, and the gateway checks the
 * read cap before anything is signed.
 *
 * `verifiedCeiling`, in base units, takes the published limit's place for a verified account when it
 * is above it (`liftedCeiling`). The debit is then a total that may go out as several burns, so the
 * cap does not bound it: each burn takes `assertWithinNetworkMax`.
 */
import type { ErrorCode } from "@obsidion/core/errors"
import { WalletError } from "@obsidion/core/errors"
import { DEFAULT_DECIMALS, PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import {
  NOMINAL_USD_VALUATION,
  checkProtocolCeiling,
  floorToTypeable,
  withdrawalLimits,
  withdrawalMax,
} from "@obsidion/front-core/headless"
import { plainDecimal } from "../money"
import { formatPublicLimit, type LimitProblem } from "./publicLimitWords"

/** The published limit in base units of a token counted as $1. */
const publishedAtomic = (decimals: number): bigint =>
  BigInt(PUBLIC_TX_LIMIT_USD) * 10n ** BigInt(decimals)

/** `verifiedCeiling` when it lifts the published limit; undefined where the published one applies. */
export const liftedCeiling = (
  verifiedCeiling: bigint | undefined,
  decimals = DEFAULT_DECIMALS,
): bigint | undefined =>
  verifiedCeiling !== undefined && verifiedCeiling > publishedAtomic(decimals)
    ? verifiedCeiling
    : undefined

/** The first limit a withdrawal of `debitAtomic` breaks; undefined when it fits. */
export function withdrawalLimitProblem(
  debitAtomic: bigint,
  txAmountCap: bigint | undefined,
  decimals = DEFAULT_DECIMALS,
  verifiedCeiling?: bigint,
): LimitProblem | undefined {
  const lifted = liftedCeiling(verifiedCeiling, decimals)
  if (lifted !== undefined) return debitAtomic > lifted ? "public" : undefined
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

/** Why a withdrawal is refused, with the limit its words name: the one that applies. */
export function withdrawalLimitRefusal(
  problem: LimitProblem,
  subject: "withdrawal" | "link" = "withdrawal",
  decimals = DEFAULT_DECIMALS,
  verifiedCeiling?: bigint,
): WalletError {
  const lifted = liftedCeiling(verifiedCeiling, decimals)
  const ceiling = lifted === undefined ? undefined : plainDecimal({ atomic: lifted, decimals })
  return new WalletError(LIMIT_REFUSALS[subject][problem], undefined, {
    data: { limit: formatPublicLimit(ceiling) },
  })
}

/** Throws the refusal for a debit over the limit. Gateways call it before anything is signed or recorded. */
export function assertWithinWithdrawalLimit(
  debitAtomic: bigint,
  txAmountCap: bigint,
  subject?: "withdrawal" | "link",
  decimals?: number,
  verifiedCeiling?: bigint,
): void {
  const problem = withdrawalLimitProblem(debitAtomic, txAmountCap, decimals, verifiedCeiling)
  if (problem) throw withdrawalLimitRefusal(problem, subject, decimals, verifiedCeiling)
}

/** Throws the refusal for one burn over the network's maximum, which no verified ceiling raises. */
export function assertWithinNetworkMax(burnAtomic: bigint, txAmountCap: bigint): void {
  if (checkProtocolCeiling(burnAtomic, txAmountCap) === "over")
    throw withdrawalLimitRefusal("protocol")
}

/** Why a send can't go, or undefined. */
export function sendLimitError(
  amountAtomic: bigint,
  decimals = DEFAULT_DECIMALS,
): string | undefined {
  if (amountAtomic <= publishedAtomic(decimals)) return undefined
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
 * The most a withdrawal of `spendableAtomic` takes within Main's limits, or within a verified
 * ceiling above the published one: the whole balance when it fits, else the limit, to the cent.
 * Undefined when the token cannot be valued.
 */
export function withdrawalMaxAtomic(
  spendableAtomic: bigint,
  txAmountCap: bigint | undefined,
  decimals = DEFAULT_DECIMALS,
  verifiedCeiling?: bigint,
): bigint | undefined {
  const lifted = liftedCeiling(verifiedCeiling, decimals)
  if (lifted !== undefined) {
    const limit = floorToTypeable(lifted, decimals)
    return spendableAtomic < limit ? spendableAtomic : limit
  }
  const max = withdrawalMax({
    spendableAtomic,
    decimals,
    valuation: NOMINAL_USD_VALUATION,
    txAmountCap,
  })
  if (max.status !== "available") return undefined
  return max.bound === "balance" ? spendableAtomic : max.atomic
}
