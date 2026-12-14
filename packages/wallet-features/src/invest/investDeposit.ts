import {
  isNativeEth,
  type CapacityEligibility,
  type DepositDisplayFacts,
  type DepositTokenOption,
  type DepositTokens,
  type SpotAsset,
} from "@obsidion/front-core/headless"

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * The coin an investing asset's deposit address asks for: ether where the address wraps it into
 * the asset's token, else the token itself. Undefined when no row of the table takes the token.
 */
export function investDepositCoin(
  tokens: Pick<DepositTokens, "options">,
  asset: Pick<SpotAsset, "held">,
): DepositTokenOption | undefined {
  const coins = tokens.options.filter((coin) => same(coin.settlesIn, asset.held.underlying))
  return coins.find((coin) => isNativeEth(coin.address)) ?? coins.find((coin) => !coin.swapped)
}

/** Why funds seen at the address are not simply credited. */
export type InvestDepositProblem = "limit" | "capacity"

/** What one deposit of an investing asset may send, in the asset's base units. */
export interface InvestDepositLimits {
  /** The most one deposit may send: the portal's cap on a credit, and the fee the sweep keeps. */
  max: bigint
  /** The most a deposit sent now is credited at once; undefined while capacity is not known. */
  now?: bigint
}

/** The deposit's limits off its row's terms and the portal's capacity; undefined until the terms are read. */
export function selectInvestDepositLimits(
  terms: Pick<DepositDisplayFacts, "sweepFeeAtomic" | "txAmountCap"> | undefined,
  capacity: CapacityEligibility,
): InvestDepositLimits | undefined {
  if (!terms) return undefined
  const max = terms.txAmountCap + terms.sweepFeeAtomic
  if (capacity.kind !== "amount-unknown") return { max }
  const fits = capacity.zero ? 0n : capacity.snapshot.availableAtomic + terms.sweepFeeAtomic
  return { max, now: fits < max ? fits : max }
}

/** What `funded` base units seen at the address lead to: a credit, or the reason there is none yet. */
export function selectInvestDepositOutcome(
  funded: bigint,
  terms: Pick<DepositDisplayFacts, "sweepFeeAtomic"> | undefined,
  limits: InvestDepositLimits | undefined,
): { problem?: InvestDepositProblem; arriving?: bigint } {
  if (limits && funded > limits.max) return { problem: "limit" }
  const problem = limits?.now !== undefined && funded > limits.now ? "capacity" : undefined
  const arriving =
    terms && funded > terms.sweepFeeAtomic ? funded - terms.sweepFeeAtomic : undefined
  return { ...(problem ? { problem } : {}), ...(arriving === undefined ? {} : { arriving }) }
}
