// hermes-check: skipped until S9 -- ZKM-2271
/**
 * The per-withdrawal limit as the sheets and the gateways apply it: each burn counts what it spends,
 * fees included, at the nominal $1 valuation of the settlement token. `txAmountCap` is the source
 * portal's `TX_AMOUNT_CAP()`; a sheet passes undefined until it is read, and the gateway checks the
 * read cap before anything is signed.
 *
 * `verifiedCeiling`, in base units, takes the published limit's place for a verified account when it
 * is above it (`liftedCeiling`). `capacity` is how many messages, each within the cap, the
 * withdrawal's transaction can carry; without it the withdrawal is one message. `withdrawalLimit`
 * puts them together, and every withdrawal check here reads it. A view names that limit through
 * `withdrawalDisplayLimit`.
 */
import type { ErrorCode } from "@obsidion/core/errors"
import { WalletError } from "@obsidion/core/errors"
import { DEFAULT_DECIMALS, PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import { checkProtocolCeiling, floorToTypeable } from "@obsidion/front-core/headless"
import { plainDecimal } from "../money"
import { formatPublicLimit, type LimitProblem } from "./publicLimitWords"

/** The published limit in base units of a token counted as $1. */
const publishedAtomic = (decimals: number): bigint =>
  BigInt(PUBLIC_TX_LIMIT_USD) * 10n ** BigInt(decimals)

/** `verifiedCeiling` when it lifts the published limit; undefined where the published one applies. */
const liftedCeiling = (verifiedCeiling: bigint | undefined, decimals: number): bigint | undefined =>
  verifiedCeiling !== undefined && verifiedCeiling > publishedAtomic(decimals)
    ? verifiedCeiling
    : undefined

/** The account's own limit, whatever its messages can carry. */
const accountLimit = (verifiedCeiling: bigint | undefined, decimals: number): bigint =>
  liftedCeiling(verifiedCeiling, decimals) ?? publishedAtomic(decimals)

/**
 * The most one withdrawal may debit, base units: the account's limit, or what its messages can carry
 * when that is less. An unread cap bounds nothing.
 */
export function withdrawalLimit(
  txAmountCap: bigint | undefined,
  decimals = DEFAULT_DECIMALS,
  verifiedCeiling?: bigint,
  capacity?: number,
): bigint {
  const account = accountLimit(verifiedCeiling, decimals)
  if (txAmountCap === undefined) return account
  const carried = capacity === undefined ? txAmountCap : txAmountCap * BigInt(capacity)
  return carried < account ? carried : account
}

/** `withdrawalLimit` as MAX takes it and a view names it: to the cent, never over the limit. */
export const withdrawalDisplayLimit = (
  txAmountCap: bigint | undefined,
  decimals = DEFAULT_DECIMALS,
  verifiedCeiling?: bigint,
  capacity?: number,
): bigint =>
  floorToTypeable(withdrawalLimit(txAmountCap, decimals, verifiedCeiling, capacity), decimals)

/**
 * What a verified ceiling makes of a direct withdrawal's limit: the display limit, and whether it is
 * over the published one. A ceiling that lifts it by a cent or more is `unread` until both the
 * network's maximum and the capacity are read.
 */
export type VerifiedLimit = { atomic: bigint; raised: boolean } | "unread"

/** The {@link VerifiedLimit} of a held tier, or of one a scan would give. */
export function verifiedWithdrawalLimit({
  txAmountCap,
  capacity,
  verifiedCeiling,
}: {
  txAmountCap?: bigint
  capacity?: number
  verifiedCeiling?: bigint
}): VerifiedLimit {
  const published = publishedAtomic(DEFAULT_DECIMALS)
  if (withdrawalDisplayLimit(undefined, DEFAULT_DECIMALS, verifiedCeiling) <= published)
    return { atomic: published, raised: false }
  if (txAmountCap === undefined || capacity === undefined) return "unread"
  const atomic = withdrawalDisplayLimit(txAmountCap, DEFAULT_DECIMALS, verifiedCeiling, capacity)
  return { atomic, raised: atomic > published }
}

/**
 * Which bound a withdrawal of `debitAtomic` is over: the one that sets its limit, `protocol` when
 * the messages carry less than the account's limit. Undefined when it fits.
 */
export function withdrawalLimitProblem(
  debitAtomic: bigint,
  txAmountCap: bigint | undefined,
  decimals = DEFAULT_DECIMALS,
  verifiedCeiling?: bigint,
  capacity?: number,
): LimitProblem | undefined {
  const limit = withdrawalLimit(txAmountCap, decimals, verifiedCeiling, capacity)
  if (debitAtomic <= limit) return undefined
  return limit < accountLimit(verifiedCeiling, decimals) ? "protocol" : "public"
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

/**
 * Why a withdrawal is refused, with the account's limit for its words, to the cent as MAX takes it.
 * `protocol` carries no figure: the account's limit is then more than the withdrawal can debit.
 */
export function withdrawalLimitRefusal(
  problem: LimitProblem,
  subject: "withdrawal" | "link" = "withdrawal",
  decimals = DEFAULT_DECIMALS,
  verifiedCeiling?: bigint,
): WalletError {
  const code = LIMIT_REFUSALS[subject][problem]
  if (problem === "protocol") return new WalletError(code)
  const atomic = withdrawalDisplayLimit(undefined, decimals, verifiedCeiling)
  return new WalletError(code, undefined, {
    data: { limit: formatPublicLimit(plainDecimal({ atomic, decimals })) },
  })
}

/** Throws the refusal for a debit over the limit. Gateways call it before anything is signed or recorded. */
export function assertWithinWithdrawalLimit(
  debitAtomic: bigint,
  txAmountCap: bigint,
  subject?: "withdrawal" | "link",
  decimals?: number,
  verifiedCeiling?: bigint,
  capacity?: number,
): void {
  const problem = withdrawalLimitProblem(
    debitAtomic,
    txAmountCap,
    decimals,
    verifiedCeiling,
    capacity,
  )
  if (problem) throw withdrawalLimitRefusal(problem, subject, decimals, verifiedCeiling)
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
 * The most a withdrawal of `spendableAtomic` takes: the whole balance when it fits
 * `withdrawalLimit`, else that limit, to the cent.
 */
export function withdrawalMaxAtomic(
  spendableAtomic: bigint,
  txAmountCap: bigint | undefined,
  decimals = DEFAULT_DECIMALS,
  verifiedCeiling?: bigint,
  capacity?: number,
): bigint {
  const bounds = [txAmountCap, decimals, verifiedCeiling, capacity] as const
  return spendableAtomic <= withdrawalLimit(...bounds)
    ? spendableAtomic
    : withdrawalDisplayLimit(...bounds)
}
