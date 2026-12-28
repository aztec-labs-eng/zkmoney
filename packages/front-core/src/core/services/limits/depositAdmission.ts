/**
 * Whether the portal may take a deposit, for every route that funds a deposit address. The sweep
 * credits what lands less the row's fee, in the row's settlement token, against `TX_AMOUNT_CAP`
 * and shared capacity; a route only sets what lands and what the user sends for it.
 */
import { isNativeEth } from "@obsidion/sdk"
import type { RequiredCredit } from "../../../oxide/portalCapacityEligibility"
import {
  checkProtocolCeiling,
  checkPublicLimit,
  publicLimitAtomic,
  type UsdValuation,
} from "./amountLimits"

/** The row the sweep deposits into, whichever route funds it. */
export interface DepositLanding {
  /**
   * The coin that lands; `swapped` when the sweep converts it before the portal credits it. Ether
   * is swapped but credits 1:1: the sweep wraps it into the row's WETH.
   */
  token: { address?: string; symbol: string; decimals: number; settlesIn: string; swapped: boolean }
  /** What the sweep keeps from what lands, base units of `token`. */
  depositFeeAtomic: bigint
  /** The row's `TX_AMOUNT_CAP()`, in settlement-token units; undefined until read. */
  txAmountCap?: bigint
  /** The least that may reach the private balance, base units of `token`. */
  minimumAtomic: bigint
}

/** What a route proposes: the most it lands, and what the user sends for it. */
export interface DepositAsk {
  /** Base units of the landing token. */
  landedAtomic: bigint
  /**
   * What leaves the user's wallet, fees included, in the coin sent: the published limit counts it.
   * Unset where no published limit applies, as for an investing asset, which only the portal caps.
   */
  gross?: { atomic: bigint; decimals: number; valuation?: UsdValuation }
}

export type DepositProblem = "minimum" | "public" | "protocol" | "valuation"

declare const admitted: unique symbol

/** The portal's answer for one ask. Only `admitDeposit` makes one. */
export interface DepositAdmission {
  /** What the portal credits; undefined when the sweep swaps first. */
  creditAtomic?: bigint
  /** The capacity meter's input. */
  required: RequiredCredit
  problem?: DepositProblem
  /** The most that may land within the published limit and the cap; undefined without a valuation. */
  maxLandedAtomic?: bigint
  readonly [admitted]: true
}

/**
 * Whether the portal credits exactly what lands of `token`: an unswapped coin, or ether, which the
 * sweep wraps 1:1 into the row's WETH.
 */
export function creditsExactly(token: { address?: string; swapped: boolean }): boolean {
  return !token.swapped || (token.address !== undefined && isNativeEth(token.address))
}

export function admitDeposit(landing: DepositLanding, ask: DepositAsk): DepositAdmission {
  const { token, depositFeeAtomic: fee, txAmountCap, minimumAtomic } = landing
  const { landedAtomic: landed, gross } = ask
  const receive = landed > fee ? landed - fee : 0n
  const creditAtomic = creditsExactly(token) ? receive : undefined
  const required: RequiredCredit =
    creditAtomic === undefined
      ? { status: "unknown" }
      : { status: "known", atomic: creditAtomic, token: token.settlesIn, decimals: token.decimals }
  const publicLimit = gross
    ? checkPublicLimit(gross.atomic, gross.decimals, gross.valuation)
    : "within"
  const problem =
    publicLimit === "valuation-unavailable"
      ? "valuation"
      : publicLimit === "over"
      ? "public"
      : checkProtocolCeiling(creditAtomic, txAmountCap) === "over"
      ? "protocol"
      : receive < minimumAtomic || creditAtomic === 0n
      ? "minimum"
      : undefined
  // The published limit in landing units, at this ask's own ratio of what lands to what is sent.
  const limit = gross && publicLimitAtomic(gross.decimals, gross.valuation)
  const byPublic =
    !gross || limit === undefined
      ? undefined
      : gross.atomic === landed
      ? limit
      : gross.atomic > 0n
      ? (limit * landed) / gross.atomic
      : undefined
  const byCap =
    creditAtomic !== undefined && txAmountCap !== undefined ? txAmountCap + fee : undefined
  const maxLandedAtomic = !gross
    ? byCap
    : byPublic !== undefined && byCap !== undefined && byCap < byPublic
    ? byCap
    : byPublic
  return {
    ...(creditAtomic !== undefined && { creditAtomic }),
    required,
    ...(problem && { problem }),
    ...(maxLandedAtomic !== undefined && { maxLandedAtomic }),
  } as DepositAdmission
}
