// What a holding's tokens are worth and earn: their price in the asset and rate, read on L1, and the
// tokens the wallet's sync keeps in the balance store.
import { bestEffort } from "@obsidion/core/errors"
import { erc4626Abi } from "viem"
import type { Address, PublicClient } from "viem"
import type { BalanceRecords } from "../../../engine/balances"
import type {
  Holding,
  HoldingsRegistry,
  SpotHolding,
  YieldHolding,
  YieldSource,
} from "../../../engine/holdings"
import type { HoldingRoute, MoveQuote } from "@obsidion/sdk"
import { readSavingsApy } from "../savings/savingsRate"
import type { MoveRoutes } from "../moves/types"
import type { ReadyHolding } from "./listHoldings"

export interface HoldingFigure {
  /** What one whole share redeems for, in the asset's base units. */
  sharePrice: bigint
  shareDecimals: number
  asset: { symbol: string; decimals: number }
  /** USD per whole asset, 18 decimals. */
  usdPerAsset: bigint
  /** The holding's token is the wrapped native token, which can leave to L1 as ETH. */
  native?: true
  /** Yearly; absent where the profile names no yield source or the read failed. */
  apy?: number
  readAt: number
}

export type HoldingFigures = Readonly<Record<string, HoldingFigure>>

/** A yield holding's yearly rate, from the source its profile entry names. */
export type HoldingYields = (
  source: YieldSource,
  vault: Address,
  shareUnit: bigint,
) => Promise<number | undefined>

const BLOCKS_PER_WEEK = 50_400n
const WEEKS_PER_YEAR = 365.25 / 7
const RATIO_SCALE = 10n ** 12n

/** The rate readers over `l1`. `sharePrice` compounds the last week's growth of the share price. */
export function holdingYields(
  l1: Pick<PublicClient, "readContract" | "getBlockNumber">,
  opts: { l1ChainId?: number } = {},
): HoldingYields {
  return async (source, vault, shareUnit) => {
    if (source.kind === "sky-ssr") return readSavingsApy(l1, vault, opts)
    const head = await l1.getBlockNumber()
    if (head <= BLOCKS_PER_WEEK) return undefined
    const priceAt = (blockNumber?: bigint) =>
      l1.readContract({
        address: vault,
        abi: erc4626Abi,
        functionName: "convertToAssets",
        args: [shareUnit],
        ...(blockNumber === undefined ? {} : { blockNumber }),
      })
    const [now, then] = await Promise.all([priceAt(), priceAt(head - BLOCKS_PER_WEEK)])
    if (then <= 0n || now <= then) return undefined
    const weekly = Number((now * RATIO_SCALE) / then) / Number(RATIO_SCALE)
    return weekly ** WEEKS_PER_YEAR - 1
  }
}

/** Reads one holding's figure; the rate only where its profile entry names a source. */
export async function readHoldingFigure(
  routes: Pick<MoveRoutes, "assetsOf" | "token" | "usdPerAsset" | "wrapsNative">,
  yields: HoldingYields | undefined,
  holding: ReadyHolding,
  route: HoldingRoute,
  now: number,
): Promise<HoldingFigure> {
  const { held } = route.deployment
  const [share, asset] = await Promise.all([routes.token(held.token), routes.token(held.asset)])
  const unit = 10n ** BigInt(share.decimals)
  const source = holding.kind === "yield" ? holding.display?.yield : undefined
  const [sharePrice, usdPerAsset, native, apy] = await Promise.all([
    routes.assetsOf(route, unit),
    routes.usdPerAsset(holding),
    routes.wrapsNative(holding),
    source && yields
      ? bestEffort("holding.yieldUnread", yields(source, held.token, unit))
      : undefined,
  ])
  return {
    sharePrice,
    shareDecimals: share.decimals,
    asset,
    usdPerAsset,
    ...(native ? { native } : {}),
    ...(apy === undefined ? {} : { apy }),
    readAt: now,
  }
}

/** USD base units, as the Savings figures count them. */
export const USD_DECIMALS = 18

export interface HoldingValue {
  featureId: string
  name?: string
  exitOnly: boolean
  /** Undefined until the balance store holds a read of the holding's token. */
  shares?: bigint
  /** When the balance store last wrote `shares`, ms. */
  sharesReadAt?: number
  figure?: HoldingFigure
  /** What the shares redeem for, in the asset's base units. */
  assets?: bigint
  /** `assets` in USD base units. */
  usd?: bigint
  /** What `assets` show as: the profile's symbol, else the asset's. */
  symbol?: string
}

export interface YieldValues {
  holdings: HoldingValue[]
  /** Every holding's shares and figure are read. */
  hydrated: boolean
  /** The value of every holding, in USD base units, once hydrated. */
  total?: bigint
  /** The rate of the total, weighted by value; absent while any held holding has none. */
  apy?: number
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** `amount` of `decimals` in USD base units, rounded down. */
export function toUsd(amount: bigint, decimals: number): bigint {
  return decimals <= USD_DECIMALS
    ? amount * 10n ** BigInt(USD_DECIMALS - decimals)
    : amount / 10n ** BigInt(decimals - USD_DECIMALS)
}

/** `usd` in the asset's base units, rounded down. */
export function fromUsd(usd: bigint, decimals: number): bigint {
  return decimals <= USD_DECIMALS
    ? usd / 10n ** BigInt(USD_DECIMALS - decimals)
    : usd * 10n ** BigInt(decimals - USD_DECIMALS)
}

/** What `valueOf` reads of a holding: its token, and how it shows. */
interface Valued {
  featureId: string
  l2Token: string
  name?: string
  exitOnly: boolean
  symbol?: string
}

const valued = (holding: Holding): Valued => ({
  featureId: holding.featureId,
  l2Token: holding.held.l2Token,
  ...(holding.display ? { name: holding.display.name } : {}),
  exitOnly: holding.exitOnly,
  ...(holding.kind === "spot" && holding.display?.symbol ? { symbol: holding.display.symbol } : {}),
})

function valueOf(
  holding: Valued,
  balances: BalanceRecords,
  scope: string | null,
  figure: HoldingFigure | undefined,
): HoldingValue {
  const entry = balances.entries.find(
    (e) => e.scope === scope && sameAddress(e.token, holding.l2Token),
  )
  const shares = entry?.atomic
  const assets =
    shares !== undefined && figure
      ? (shares * figure.sharePrice) / 10n ** BigInt(figure.shareDecimals)
      : undefined
  const symbol = holding.symbol ?? figure?.asset.symbol
  return {
    featureId: holding.featureId,
    ...(holding.name ? { name: holding.name } : {}),
    exitOnly: holding.exitOnly,
    ...(shares === undefined ? {} : { shares }),
    ...(entry?.readAt === undefined ? {} : { sharesReadAt: entry.readAt }),
    ...(figure ? { figure } : {}),
    ...(assets === undefined || !figure ? {} : { assets, usd: assetsUsd(assets, figure) }),
    ...(symbol === undefined ? {} : { symbol }),
  }
}

const valuesOf = (
  registry: HoldingsRegistry | undefined,
  balances: BalanceRecords,
  scope: string | null,
  figures: HoldingFigures,
) =>
  (registry?.holdings ?? []).map((h) => valueOf(valued(h), balances, scope, figures[h.featureId]))

/** A position outside the registry that the wallet still values and moves out of. */
export interface LegacyHolding {
  featureId: string
  name: string
  l2Token: string
  figure?: HoldingFigure
}

/**
 * The yield holdings with what each holds, their total and its rate. A legacy holding counts only
 * once its shares are read above zero, and never where a listed holding holds its token.
 */
export function selectYieldValues(
  registry: HoldingsRegistry<YieldHolding> | undefined,
  balances: BalanceRecords,
  scope: string | null,
  figures: HoldingFigures,
  legacy: readonly LegacyHolding[] = [],
): YieldValues {
  const listed = registry?.holdings ?? []
  const legacyValues = legacy
    .filter((l) => !listed.some((h) => sameAddress(h.held.l2Token, l.l2Token)))
    .map((l) => valueOf({ ...l, exitOnly: true }, balances, scope, l.figure))
    .filter((v) => (v.shares ?? 0n) > 0n)
  const holdings = [...valuesOf(registry, balances, scope, figures), ...legacyValues]
  const hydrated = !!registry && holdings.every((h) => h.usd !== undefined)
  if (!hydrated) return { holdings, hydrated }
  const total = holdings.reduce((sum, h) => sum + h.usd!, 0n)
  const held = holdings.filter((h) => h.usd! > 0n)
  const rated = held.every((h) => h.figure?.apy !== undefined)
  const apy =
    held.length === 0
      ? holdings[0]?.figure?.apy
      : rated && total > 0n
      ? held.reduce((sum, h) => sum + h.figure!.apy! * Number((h.usd! * 10_000n) / total), 0) /
        10_000
      : undefined
  return { holdings, hydrated, total, ...(apy === undefined ? {} : { apy }) }
}

/** The spot holdings with what each holds, in the profile's order. */
export const selectSpotValues = (
  registry: HoldingsRegistry<SpotHolding> | undefined,
  balances: BalanceRecords,
  scope: string | null,
  figures: HoldingFigures,
): HoldingValue[] => valuesOf(registry, balances, scope, figures)

/** What a move's review shows, in USD base units beside the burn's own `amount`. */
export interface MoveFigures {
  direction: "in" | "out"
  /** What the source burns: the base's token moving in, the holding's moving out. */
  amount: bigint
  /** What the burn is worth. */
  value: bigint
  /** What lands, at the vault's current rate. */
  net: bigint
  /** `value - net`: the tips, the base's fee and the conversion's. */
  fee: bigint
}

/** `assets` at the figure's asset price, in USD base units. */
export const assetsUsd = (assets: bigint, figure: HoldingFigure): bigint =>
  (toUsd(assets, figure.asset.decimals) * figure.usdPerAsset) / 10n ** 18n

/** `shares` at the figure's share price, in USD base units. */
export const sharesUsd = (shares: bigint, figure: HoldingFigure): bigint =>
  assetsUsd((shares * figure.sharePrice) / 10n ** BigInt(figure.shareDecimals), figure)

/**
 * A quote's figures: moving in, the shares it buys at today's price; moving out, the asset paid.
 * The base's token is priced as the asset.
 */
export function moveQuoteFigures(
  quote: Pick<MoveQuote, "direction" | "amount" | "expectedOut" | "conversionFee">,
  figure: HoldingFigure,
  baseDecimals: number,
): MoveFigures {
  const { direction, amount } = quote
  const value =
    direction === "in"
      ? (toUsd(amount, baseDecimals) * figure.usdPerAsset) / 10n ** 18n
      : sharesUsd(amount, figure)
  const net =
    direction === "in"
      ? sharesUsd(quote.expectedOut, figure)
      : assetsUsd(quote.expectedOut - quote.conversionFee, figure)
  return { direction, amount, value, net, fee: value > net ? value - net : 0n }
}
