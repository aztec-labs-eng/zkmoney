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

/** A coin Add money offers that lands in an investing asset. */
export interface InvestCoin {
  asset: SpotAsset
  coin: DepositTokenOption
}

/**
 * The coins Add money lists after Wallet's that land in an investing asset: one per listed asset
 * the table takes, none Wallet already lists. None while the account owes or claims its name, which
 * deposits through Wallet's own steps.
 */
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

/**
 * What a bridge-in lands as in each investing asset, from Add money's investing coins and the
 * status of the investing assets' read: that status while the read is pending or failed, since
 * `coins` is then empty whether or not an asset takes ETH. Each coin while the account owes or
 * claims its name, when `coins` is empty on purpose.
 */
export function selectBridgeInvested(
  coins: readonly InvestCoin[],
  assets: QueryState<unknown>["status"],
  settling: boolean,
): BridgeInvested {
  return settling || assets === "ready" ? coins.map(({ coin }) => coin) : assets
}

/** What a deposit address has taken in of an investing asset, in the asset's base units. */
export interface InvestDepositFunds {
  /** Waiting at the address for a sweep. */
  held: bigint
  /** What the sweeps recorded at the address took out of it, their fees included. */
  swept: bigint
  /** What those sweeps credit. */
  credited: bigint
}

/**
 * `asset`'s funds at a deposit address, off its rail record: what it holds of the `coins`, and its
 * sweeps onto the asset's portal. The address is shared with Main, so another coin held there, or
 * swept from there, is Main's deposit.
 */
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
  /**
   * The most the address has taken in of the asset, held and swept together. It never falls: a
   * sweep empties the address before the record names it.
   */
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

/**
 * What `funded` base units taken in at the address lead to: a credit, or the reason there is none
 * yet. The limits apply to what no recorded sweep has taken, and a sweep's credit is the record's.
 */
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
