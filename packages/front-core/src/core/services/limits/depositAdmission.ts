import { isNativeEth } from "@obsidion/sdk"
import type { RequiredCredit } from "../../../oxide/portalCapacityEligibility"
import {
  checkProtocolCeiling,
  checkPublicLimit,
  publicLimitAtomic,
  type UsdValuation,
} from "./amountLimits"

export interface DepositLanding {
  token: { address?: string; symbol: string; decimals: number; settlesIn: string; swapped: boolean }
  depositFeeAtomic: bigint
  txAmountCap?: bigint
  minimumAtomic: bigint
}

export interface DepositAsk {
  landedAtomic: bigint
  gross?: { atomic: bigint; decimals: number; valuation?: UsdValuation }
}

export type DepositProblem = "minimum" | "public" | "protocol" | "valuation"

declare const admitted: unique symbol

export interface DepositAdmission {
  creditAtomic?: bigint
  required: RequiredCredit
  problem?: DepositProblem
  maxLandedAtomic?: bigint
  readonly [admitted]: true
}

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
