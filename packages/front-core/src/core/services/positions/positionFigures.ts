// What a position's shares are worth and earn: its share price and rate, read on L1, and the
// shares the wallet's sync keeps in the balance store.
import { bestEffort } from "@obsidion/core/errors"
import { erc4626Abi } from "viem"
import type { Address, PublicClient } from "viem"
import type { BalanceRecords } from "../../../engine/balances"
import type { Position, PositionYieldSource, PositionsRegistry } from "../../../engine/positions"
import { readSavingsApy } from "../savings/savingsPosition"
import type { PositionQuote, VaultRoute, VaultRoutes } from "./types"
import type { VaultPosition } from "./listPositions"

export interface PositionFigure {
  /** What one whole share redeems for, in the asset's base units. */
  sharePrice: bigint
  shareDecimals: number
  asset: { symbol: string; decimals: number }
  /** USD per whole asset, 18 decimals. */
  usdPerAsset: bigint
  /** The position's token is the wrapped native token, which can leave to L1 as ETH. */
  native?: true
  /** Yearly; absent where the profile names no yield source or the read failed. */
  apy?: number
  readAt: number
}

export type PositionFigures = Readonly<Record<string, PositionFigure>>

/** A position's yearly rate, from the source its profile entry names. */
export type PositionYields = (
  source: PositionYieldSource,
  vault: Address,
  shareUnit: bigint,
) => Promise<number | undefined>

const BLOCKS_PER_WEEK = 50_400n
const WEEKS_PER_YEAR = 365.25 / 7
const RATIO_SCALE = 10n ** 12n

/** The rate readers over `l1`. `sharePrice` compounds the last week's growth of the share price. */
export function positionYields(
  l1: Pick<PublicClient, "readContract" | "getBlockNumber">,
  opts: { l1ChainId?: number } = {},
): PositionYields {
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

/** Reads one position's figure; the rate only where its profile entry names a source. */
export async function readPositionFigure(
  routes: Pick<VaultRoutes, "assetsOf" | "token" | "usdPerAsset" | "wrapsNative">,
  yields: PositionYields | undefined,
  position: VaultPosition,
  route: VaultRoute,
  now: number,
): Promise<PositionFigure> {
  const { vault } = route.deployment
  const [share, asset] = await Promise.all([
    routes.token(position.position.underlying as Address),
    routes.token(vault.asset),
  ])
  const unit = 10n ** BigInt(share.decimals)
  const source = position.display?.yield
  const [sharePrice, usdPerAsset, native, apy] = await Promise.all([
    routes.assetsOf(route, unit),
    routes.usdPerAsset(position),
    routes.wrapsNative(position),
    source && yields
      ? bestEffort("position.yieldUnread", yields(source, vault.address, unit))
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

export interface PositionHolding {
  featureId: string
  name?: string
  exitOnly: boolean
  /** Undefined until the balance store holds a read of the position's token. */
  shares?: bigint
  /** When the balance store last wrote `shares`, ms. */
  sharesReadAt?: number
  figure?: PositionFigure
  /** What the shares redeem for, in the asset's base units. */
  assets?: bigint
  /** `assets` in USD base units. */
  usd?: bigint
  /** What `assets` show as: the profile's symbol, else the asset's. */
  symbol?: string
}

export interface PositionHoldings {
  positions: PositionHolding[]
  /** Every position's shares and figure are read. */
  hydrated: boolean
  /** The value of every position held, in USD base units, once hydrated. */
  total?: bigint
  /** The rate of the total, weighted by value; absent while any held position has none. */
  apy?: number
  /** The token positions, in the profile's order; they count in neither the total nor the rate. */
  tokens: PositionHolding[]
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

function holding(
  position: Position,
  balances: BalanceRecords,
  scope: string | null,
  figure: PositionFigure | undefined,
): PositionHolding {
  const entry = balances.entries.find(
    (e) => e.scope === scope && sameAddress(e.token, position.position.l2Token),
  )
  const shares = entry?.atomic
  const assets =
    shares !== undefined && figure
      ? (shares * figure.sharePrice) / 10n ** BigInt(figure.shareDecimals)
      : undefined
  const symbol = position.display?.symbol ?? figure?.asset.symbol
  return {
    featureId: position.featureId,
    ...(position.display ? { name: position.display.name } : {}),
    exitOnly: position.exitOnly,
    ...(shares === undefined ? {} : { shares }),
    ...(entry?.readAt === undefined ? {} : { sharesReadAt: entry.readAt }),
    ...(figure ? { figure } : {}),
    ...(assets === undefined || !figure ? {} : { assets, usd: assetsUsd(assets, figure) }),
    ...(symbol === undefined ? {} : { symbol }),
  }
}

/** The registry's vault positions with what each holds and their total, and its token positions. */
export function selectPositionHoldings(
  registry: PositionsRegistry | undefined,
  balances: BalanceRecords,
  scope: string | null,
  figures: PositionFigures,
): PositionHoldings {
  const ofKind = (kind: Position["kind"]) =>
    (registry?.positions ?? [])
      .filter((p) => p.kind === kind)
      .map((p) => holding(p, balances, scope, figures[p.featureId]))
  const positions = ofKind("vault")
  const tokens = ofKind("token")
  const hydrated = !!registry && positions.every((p) => p.usd !== undefined)
  if (!hydrated) return { positions, hydrated, tokens }
  const total = positions.reduce((sum, p) => sum + p.usd!, 0n)
  const held = positions.filter((p) => p.usd! > 0n)
  const rated = held.every((p) => p.figure?.apy !== undefined)
  const apy =
    held.length === 0
      ? positions[0]?.figure?.apy
      : rated && total > 0n
      ? held.reduce((sum, p) => sum + p.figure!.apy! * Number((p.usd! * 10_000n) / total), 0) /
        10_000
      : undefined
  return { positions, hydrated, total, tokens, ...(apy === undefined ? {} : { apy }) }
}

/** What a move's review shows, in USD base units beside the burn's own `amount`. */
export interface PositionMoveFigures {
  direction: "in" | "out"
  /** What the source burns: Main's token moving in, shares moving out. */
  amount: bigint
  /** What the burn is worth. */
  value: bigint
  /** What lands, at the vault's current rate. */
  net: bigint
  /** `value - net`: the tips, Main's fee and the conversion's. */
  fee: bigint
}

/** `assets` at the figure's asset price, in USD base units. */
export const assetsUsd = (assets: bigint, figure: PositionFigure): bigint =>
  (toUsd(assets, figure.asset.decimals) * figure.usdPerAsset) / 10n ** 18n

/** `shares` at the figure's share price, in USD base units. */
export const sharesUsd = (shares: bigint, figure: PositionFigure): bigint =>
  assetsUsd((shares * figure.sharePrice) / 10n ** BigInt(figure.shareDecimals), figure)

/** A quote's figures: moving in, the shares it buys at today's price; moving out, the asset paid. */
export function positionQuoteFigures(
  quote: Pick<PositionQuote, "direction" | "amount" | "expectedOut" | "conversionFee">,
  figure: PositionFigure,
  mainDecimals: number,
): PositionMoveFigures {
  const { direction, amount } = quote
  const value = direction === "in" ? toUsd(amount, mainDecimals) : sharesUsd(amount, figure)
  const net =
    direction === "in"
      ? sharesUsd(quote.expectedOut, figure)
      : assetsUsd(quote.expectedOut - quote.conversionFee, figure)
  return { direction, amount, value, net, fee: value > net ? value - net : 0n }
}
