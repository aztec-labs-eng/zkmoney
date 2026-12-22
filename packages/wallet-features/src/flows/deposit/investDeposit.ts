import {
  isNativeEth,
  type CapacityEligibility,
  type DepositDisplayFacts,
  type DepositTokenOption,
  type DepositTokens,
  type InvestLineFigures,
  type QueryState,
  type SipaDeposit,
  type SpotAsset,
} from "@obsidion/front-core/headless"
import type { BridgeInvested } from "./bridgeChains"

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export function investDepositCoin(
  tokens: Pick<DepositTokens, "options">,
  asset: Pick<SpotAsset, "held">,
): DepositTokenOption | undefined {
  const coins = tokens.options.filter((coin) => same(coin.settlesIn, asset.held.underlying))
  return coins.find((coin) => isNativeEth(coin.address)) ?? coins.find((coin) => !coin.swapped)
}

export interface InvestCoin {
  asset: SpotAsset
  coin: DepositTokenOption
}

export function selectInvestCoins(
  lines: readonly Pick<InvestLineFigures, "asset" | "delisted">[],
  tokens: Pick<DepositTokens, "options">,
  offered: readonly Pick<DepositTokenOption, "symbol">[],
  settling: boolean,
): InvestCoin[] {
  if (settling) return []
  return lines.flatMap(({ asset, delisted }) => {
    const coin = !delisted && investDepositCoin(tokens, asset)
    return coin && !offered.some((c) => c.symbol === coin.symbol) ? [{ asset, coin }] : []
  })
}

export function selectBridgeInvested(
  coins: readonly InvestCoin[],
  assets: QueryState<unknown>["status"],
  settling: boolean,
): BridgeInvested {
  return settling || assets === "ready" ? coins.map(({ coin }) => coin) : assets
}

export interface InvestDepositFunds {
  held: bigint
  swept: bigint
  credited: bigint
}

export function selectInvestDepositFunds(
  record: Pick<SipaDeposit, "heldBalances" | "pendingSweeps" | "sweeps"> | undefined,
  asset: Pick<SpotAsset, "held">,
  coins: readonly string[],
): InvestDepositFunds {
  const held = [...new Set(coins.map((coin) => coin.toLowerCase()))].reduce(
    (sum, coin) => sum + BigInt(record?.heldBalances?.[coin] ?? 0),
    0n,
  )
  const sweeps = [
    ...(record?.sweeps ?? []).map(({ portal, netAmount, fee }) => ({
      portal,
      net: netAmount,
      fee,
    })),
    ...(record?.pendingSweeps ?? []).map(({ portal, amount, fee }) => ({
      portal,
      net: amount,
      fee,
    })),
  ].filter(({ portal }) => portal !== undefined && same(portal, asset.held.portal))
  const credited = sweeps.reduce((sum, { net }) => sum + BigInt(net), 0n)
  const fees = sweeps.reduce((sum, { fee }) => sum + BigInt(fee ?? 0), 0n)
  return { held, swept: credited + fees, credited }
}

export interface InvestDepositState {
  funded?: bigint
}

export type InvestDepositEvent = { type: "seen"; funds: Pick<InvestDepositFunds, "held" | "swept"> }

export function investDepositTransition(
  s: InvestDepositState,
  e: InvestDepositEvent,
): InvestDepositState {
  const seen = e.funds.held + e.funds.swept
  return seen > (s.funded ?? 0n) ? { ...s, funded: seen } : s
}

export type InvestDepositProblem = "limit" | "capacity"

export interface InvestDepositLimits {
  max: bigint
  now?: bigint
}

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

export function selectInvestDepositOutcome(
  funded: bigint,
  funds: Pick<InvestDepositFunds, "swept" | "credited">,
  terms: Pick<DepositDisplayFacts, "sweepFeeAtomic"> | undefined,
  limits: InvestDepositLimits | undefined,
): { problem?: InvestDepositProblem; arriving?: bigint } {
  const waiting = funded > funds.swept ? funded - funds.swept : 0n
  if (limits && waiting > limits.max) return { problem: "limit" }
  const problem = limits?.now !== undefined && waiting > limits.now ? "capacity" : undefined
  const next = terms && waiting > terms.sweepFeeAtomic ? waiting - terms.sweepFeeAtomic : 0n
  const arriving = funds.credited + next
  return { ...(problem ? { problem } : {}), ...(arriving > 0n ? { arriving } : {}) }
}
