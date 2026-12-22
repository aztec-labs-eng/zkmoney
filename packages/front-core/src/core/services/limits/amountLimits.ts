import { PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"
import { AMOUNT_MAX_DECIMALS } from "../../../utils/validate"

export interface UsdValuation {
  source: string
  usdPerToken: { numerator: bigint; denominator: bigint }
}

export const NOMINAL_USD_VALUATION: UsdValuation = {
  source: "nominal-1-usd-per-token",
  usdPerToken: { numerator: 1n, denominator: 1n },
}

export function depositTokenValuation(input: {
  accepted: readonly string[]
  token: string
}): UsdValuation | undefined {
  const token = input.token.toLowerCase()
  return input.accepted.some((accepted) => accepted.toLowerCase() === token)
    ? NOMINAL_USD_VALUATION
    : undefined
}

export type PublicLimitCheck = "within" | "over" | "valuation-unavailable"

export type ProtocolCeilingCheck = "within" | "over" | "credit-unknown"

export function floorToTypeable(atomic: bigint, decimals: number): bigint {
  if (decimals <= AMOUNT_MAX_DECIMALS) return atomic
  const step = 10n ** BigInt(decimals - AMOUNT_MAX_DECIMALS)
  return atomic - (atomic % step)
}

function validValuation(valuation: UsdValuation | undefined): valuation is UsdValuation {
  return (
    !!valuation && valuation.usdPerToken.numerator > 0n && valuation.usdPerToken.denominator > 0n
  )
}

export function publicLimitAtomic(
  decimals: number,
  valuation: UsdValuation | undefined,
): bigint | undefined {
  if (!validValuation(valuation)) return undefined
  const { numerator, denominator } = valuation.usdPerToken
  const limit = (BigInt(PUBLIC_TX_LIMIT_USD) * denominator * 10n ** BigInt(decimals)) / numerator
  return floorToTypeable(limit, decimals)
}

export function checkPublicLimit(
  grossAtomic: bigint,
  decimals: number,
  valuation: UsdValuation | undefined,
): PublicLimitCheck {
  if (!validValuation(valuation)) return "valuation-unavailable"
  const { numerator, denominator } = valuation.usdPerToken
  const worth = grossAtomic * numerator
  const limit = BigInt(PUBLIC_TX_LIMIT_USD) * denominator * 10n ** BigInt(decimals)
  return worth > limit ? "over" : "within"
}

export function checkProtocolCeiling(
  creditAtomic: bigint | undefined,
  txAmountCap: bigint | undefined,
): ProtocolCeilingCheck {
  if (creditAtomic === undefined || txAmountCap === undefined) return "credit-unknown"
  return creditAtomic > txAmountCap ? "over" : "within"
}

export interface WithdrawalLimits {
  publicLimit: PublicLimitCheck
  protocolCeiling: ProtocolCeilingCheck
}

export function withdrawalLimits(input: {
  debitAtomic: bigint
  decimals: number
  valuation: UsdValuation | undefined
  txAmountCap: bigint | undefined
}): WithdrawalLimits {
  return {
    publicLimit: checkPublicLimit(input.debitAtomic, input.decimals, input.valuation),
    protocolCeiling: checkProtocolCeiling(input.debitAtomic, input.txAmountCap),
  }
}

export type WithdrawalMax =
  | { status: "available"; atomic: bigint; bound: "balance" | "public-limit" | "protocol-ceiling" }
  | { status: "valuation-unavailable" }

export function withdrawalMax(input: {
  spendableAtomic: bigint
  decimals: number
  valuation: UsdValuation | undefined
  txAmountCap: bigint | undefined
}): WithdrawalMax {
  return withdrawalMaxNet({ ...input, feeAtomic: 0n })
}

export function withdrawalMaxNet(input: {
  spendableAtomic: bigint
  feeAtomic: bigint
  decimals: number
  valuation: UsdValuation | undefined
  txAmountCap: bigint | undefined
}): WithdrawalMax {
  const limit = publicLimitAtomic(input.decimals, input.valuation)
  if (limit === undefined) return { status: "valuation-unavailable" }
  const candidates: { atomic: bigint; bound: "balance" | "public-limit" | "protocol-ceiling" }[] = [
    { atomic: input.spendableAtomic, bound: "balance" },
    { atomic: limit, bound: "public-limit" },
    ...(input.txAmountCap === undefined
      ? []
      : [{ atomic: input.txAmountCap, bound: "protocol-ceiling" as const }]),
  ]
  const least = candidates.reduce((a, b) => (b.atomic < a.atomic ? b : a))
  const net = least.atomic - input.feeAtomic
  return {
    status: "available",
    atomic: net > 0n ? floorToTypeable(net, input.decimals) : 0n,
    bound: least.bound,
  }
}
