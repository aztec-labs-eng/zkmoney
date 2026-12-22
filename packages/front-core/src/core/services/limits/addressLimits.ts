import type { CapacityEligibility } from "../../../oxide/portalCapacityEligibility"
import {
  checkProtocolCeiling,
  checkPublicLimit,
  floorToTypeable,
  publicLimitAtomic,
  type ProtocolCeilingCheck,
  type PublicLimitCheck,
  type UsdValuation,
} from "./amountLimits"

export type AddressRoute = {
  txAmountCap?: bigint
} & (
  | { kind: "deposit"; decimals: number; swap: boolean; feeAtomic?: bigint }
  | { kind: "fixed-request"; decimals: number; requestedAtomic: bigint; feeAtomic: bigint }
  | { kind: "open-request"; decimals: number; feeAtomic: bigint }
)

export interface AmountBasis {
  sendAtomic?: bigint
  creditAtomic?: bigint
  deductionAtomic?: bigint
}

export function addressAmountBasis(route: AddressRoute): AmountBasis {
  switch (route.kind) {
    case "deposit":
      return { deductionAtomic: route.swap ? undefined : route.feeAtomic }
    case "fixed-request":
      return {
        sendAtomic: route.requestedAtomic + route.feeAtomic,
        creditAtomic: route.requestedAtomic,
        deductionAtomic: route.feeAtomic,
      }
    case "open-request":
      return { deductionAtomic: route.feeAtomic }
  }
}

export function maximumSendAtomic(
  route: AddressRoute,
  valuation: UsdValuation | undefined,
): bigint | undefined {
  const limit = publicLimitAtomic(route.decimals, valuation)
  if (limit === undefined) return undefined
  if (route.kind === "deposit" && route.swap) return limit
  const { txAmountCap } = route
  if (txAmountCap === undefined) return undefined
  const { deductionAtomic } = addressAmountBasis(route)
  if (deductionAtomic === undefined) return limit <= txAmountCap ? limit : undefined
  const ceiling = floorToTypeable(txAmountCap + deductionAtomic, route.decimals)
  return ceiling < limit ? ceiling : limit
}

export function maximumCreditAtomic(
  route: AddressRoute,
  valuation: UsdValuation | undefined,
): bigint | undefined {
  if (route.kind === "deposit" && route.swap) return undefined
  const { deductionAtomic } = addressAmountBasis(route)
  const maxSend = maximumSendAtomic(route, valuation)
  if (maxSend === undefined || deductionAtomic === undefined) return undefined
  return maxSend > deductionAtomic ? maxSend - deductionAtomic : 0n
}

export interface FixedAmountLimits {
  publicLimit: PublicLimitCheck
  protocolCeiling: ProtocolCeilingCheck
  over?: "public" | "protocol"
}

export function fixedAmountLimits(
  route: AddressRoute,
  valuation: UsdValuation | undefined,
): FixedAmountLimits | undefined {
  const { sendAtomic, creditAtomic } = addressAmountBasis(route)
  if (sendAtomic === undefined) return undefined
  const publicLimit = checkPublicLimit(sendAtomic, route.decimals, valuation)
  const protocolCeiling = checkProtocolCeiling(creditAtomic, route.txAmountCap)
  const over =
    publicLimit === "over" ? "public" : protocolCeiling === "over" ? "protocol" : undefined
  return { publicLimit, protocolCeiling, ...(over ? { over } : {}) }
}

export function maximumSendForCapacity(
  route: AddressRoute,
  availableAtomic: bigint,
  valuation: UsdValuation | undefined,
): bigint | undefined {
  const maxSend = maximumSendAtomic(route, valuation)
  if (maxSend === undefined || (route.kind === "deposit" && route.swap)) return undefined
  const { deductionAtomic } = addressAmountBasis(route)
  if (deductionAtomic === undefined) return undefined
  const fits = floorToTypeable(availableAtomic + deductionAtomic, route.decimals)
  return fits < maxSend ? fits : maxSend
}

export type AddressShareDecision = "allow" | "warn-zero" | "warn-unknown" | "block"

export function addressShareDecision(
  eligibility: CapacityEligibility,
  fixedAmount: boolean,
): AddressShareDecision {
  switch (eligibility.kind) {
    case "exceeds-operation-cap":
    case "exceeds-ceiling":
    case "exceeds-available":
      return "block"
    case "fits":
      return "allow"
    case "amount-unknown":
      if (eligibility.zero) return "warn-zero"
      return fixedAmount ? "warn-unknown" : "allow"
    default:
      return "warn-unknown"
  }
}
