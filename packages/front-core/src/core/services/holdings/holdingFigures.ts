// What a holding line's shares are worth and earn: the price read on L1 (a vault's share price and
// rate, or an asset's dollar price), the shares the wallet's sync keeps in the balance store, and
// the cost of those shares from the moves.
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { bestEffort } from "@obsidion/core/errors"
import type { Holding, PriceSource, SpotHolding } from "@obsidion/core/oxide"
import { readAssetUsd, type PriceClient } from "@obsidion/sdk"
import { ContractFunctionZeroDataError, erc20Abi, erc4626Abi } from "viem"
import type { Address, BaseError, PublicClient } from "viem"
import type { BalanceEntry } from "../../../engine/balances"
import {
  holdingEarned,
  holdingEarnedPending,
  holdingLedger,
  lineMoves,
} from "../../../engine/holdingLedger"
import type { LedgerBurn, LedgerMove } from "../../../engine/holdingLedger"
import { heldShares } from "../../../engine/holdings"
import type { HoldingLine } from "../../../engine/holdings"
import type { RecordSet } from "../../../engine/persistentStore"
import type { QueryEntry, QueryFactory, QueryState } from "../../../engine/query"
import { makeLimiter } from "../../../utils/makeLimiter"
import { rescale } from "../../../utils/rescale"

export type HoldingsL1 = PriceClient & Pick<PublicClient, "getBlockNumber">

/** A rate of `RATE_SCALE` is 100% a year. */
export const RATE_SCALE = 10n ** 18n

/** The vault's side of a holding, read on L1. A spot holding's share is its asset. */
export interface HoldingPrice {
  /** What one whole share redeems for, in the vault asset's base units. */
  sharePrice: bigint
  shareDecimals: number
  /** The share token's symbol, as the vault gives it. */
  shareSymbol: string
  assetDecimals: number
  /** The vault asset's symbol, as its token gives it. */
  assetSymbol: string
  /**
   * The yearly yield in `RATE_SCALE`; absent before the vault is a window old, when unread, and for
   * a spot holding.
   */
  rate?: bigint
  /** USD per whole asset, 18 decimals. Absent, the asset is worth $1. */
  usdPerAsset?: bigint
  readAt: number
}

const USD_DECIMALS = 18
const ONE_USD = 10n ** BigInt(USD_DECIMALS)

/** What a holding's price read takes. */
export type PricedHolding =
  | (Pick<Holding, "held"> & { kind: "yield" })
  | Pick<SpotHolding, "held" | "kind" | "spot">

/** How often a holding's price is read while something shows it. */
export const HOLDING_PRICE_EVERY_MS = 60_000
/** Holdings read at once: a few calls each, never one burst. */
const HOLDINGS_AT_ONCE = 3
/** A 52nd of a 365.25-day year in 12 s blocks: the rate compounds the window's growth 52 times. */
export const RATE_WINDOW_BLOCKS = 50_573n
const WINDOWS_PER_YEAR = 52

/** The yearly rate of a share price that grew from `then` to `now` over one window. */
export function yearlyRate(now: bigint, then: bigint): bigint {
  const growth = (now * RATE_SCALE) / then
  let year = RATE_SCALE
  for (let i = 0; i < WINDOWS_PER_YEAR; i++) year = (year * growth) / RATE_SCALE
  return year - RATE_SCALE
}

/** What `shares` redeem for at `price`, in the vault asset's base units. */
export const holdingValue = (shares: bigint, price: HoldingPrice): bigint =>
  (shares * price.sharePrice) / 10n ** BigInt(price.shareDecimals)

/** What `shares` redeem for, at `DEFAULT_DECIMALS`: the scale the wallet's dollar figures share. */
export const holdingUsd = (shares: bigint, price: HoldingPrice): bigint =>
  assetUsd(holdingValue(shares, price), price)

/** An amount of the vault's asset in dollars, at `DEFAULT_DECIMALS`. */
export const assetUsd = (
  assets: bigint,
  { assetDecimals, usdPerAsset = ONE_USD }: Pick<HoldingPrice, "assetDecimals" | "usdPerAsset">,
): bigint => rescale(assets * usdPerAsset, assetDecimals + USD_DECIMALS, DEFAULT_DECIMALS)

/** A vault with no code at the block read: it is younger than the window. */
const unborn = (err: unknown) =>
  !!(err as Partial<BaseError>).walk?.((e) => e instanceof ContractFunctionZeroDataError)

/**
 * Each holding's price, keyed by its vault, or by a spot holding's token and price source: read
 * when a view subscribes, every minute while it does, and by a task's `read()` once a minute old. A
 * pass reads the L1 head once, and per holding the latest share price and the price a window before
 * that head, three holdings at a time; the decimals and symbols of the share and of the asset are
 * read once. Only the earlier read is pinned, so a node a block behind still prices the holding. A
 * spot holding reads its token's decimals and symbol once, and its dollar price each pass.
 */
export function holdingPrices(
  query: QueryFactory,
  /** Opened on the first read, so building the reads opens no client. */
  l1: () => HoldingsL1,
  now: () => number,
): (holding: PricedHolding) => QueryEntry<HoldingPrice> {
  const limit = makeLimiter(HOLDINGS_AT_ONCE)
  // Half the price's period, so every price of one pass shares a head and the next pass reads anew.
  const head = query<[], bigint>("holdingsHead", {
    load: () => l1().getBlockNumber({ cacheTime: 0 }),
    stale: HOLDING_PRICE_EVERY_MS / 2,
  })()
  const tokenUnits = query<[token: string], [decimals: number, symbol: string]>("tokenUnits", {
    load: (token) => {
      const at = { address: token as Address, abi: erc20Abi } as const
      return Promise.all([
        l1().readContract({ ...at, functionName: "decimals" }),
        l1().readContract({ ...at, functionName: "symbol" }),
      ])
    },
  })
  const spotPrice = query<[token: string, source: PriceSource], HoldingPrice>("spotPrice", {
    load: (token, source, signal) =>
      limit(async () => {
        const [decimals, symbol] = await tokenUnits(token).read(signal)
        const { usdPerToken } = await readAssetUsd(l1(), source, decimals)
        return {
          sharePrice: 10n ** BigInt(decimals),
          shareDecimals: decimals,
          shareSymbol: symbol,
          assetDecimals: decimals,
          assetSymbol: symbol,
          usdPerAsset: usdPerToken,
          readAt: now(),
        }
      }),
    poll: HOLDING_PRICE_EVERY_MS,
    stale: HOLDING_PRICE_EVERY_MS,
  })
  const units = query<
    [vault: string],
    [shareDecimals: number, shareSymbol: string, assetDecimals: number, assetSymbol: string]
  >("holdingUnits", {
    load: async (vault, signal) => {
      const [share, asset] = await Promise.all([
        tokenUnits(vault).read(signal),
        l1()
          .readContract({ address: vault as Address, abi: erc4626Abi, functionName: "asset" })
          .then((asset) => tokenUnits(asset).read(signal)),
      ])
      return [...share, ...asset]
    },
  })
  const price = query<[vault: string], HoldingPrice>("holdingPrice", {
    load: (vault, signal) =>
      limit(async () => {
        const [at, [shareDecimals, shareSymbol, assetDecimals, assetSymbol]] = await Promise.all([
          head.read(signal),
          units(vault).read(signal),
        ])
        const unit = 10n ** BigInt(shareDecimals)
        const priceAt = (blockNumber?: bigint) =>
          l1().readContract({
            address: vault as Address,
            abi: erc4626Abi,
            functionName: "convertToAssets",
            args: [unit],
            ...(blockNumber === undefined ? {} : { blockNumber }),
          })
        const [sharePrice, then] = await Promise.all([
          priceAt(),
          at > RATE_WINDOW_BLOCKS
            ? bestEffort(
                "holding.rateUnread",
                priceAt(at - RATE_WINDOW_BLOCKS).catch((err: unknown) => {
                  if (unborn(err)) return undefined
                  throw err
                }),
              )
            : undefined,
        ])
        return {
          sharePrice,
          shareDecimals,
          shareSymbol,
          assetDecimals,
          assetSymbol,
          ...(then !== undefined && then > 0n ? { rate: yearlyRate(sharePrice, then) } : {}),
          readAt: now(),
        }
      }),
    poll: HOLDING_PRICE_EVERY_MS,
    stale: HOLDING_PRICE_EVERY_MS,
  })
  return (holding) =>
    holding.kind === "yield"
      ? price(holding.held.underlying)
      : spotPrice(holding.held.underlying, holding.spot.price)
}

export interface HoldingFigures {
  /** Undefined until the balance store holds a read of the line's token. */
  shares?: bigint
  rate?: bigint
  /** What the shares redeem for, in the vault asset's base units. */
  value?: bigint
  /** A yield line's `value` less what the shares cost, in the asset; undefined while unknown. */
  earned?: bigint
  /**
   * What the shares earned, in dollars at `DEFAULT_DECIMALS`; undefined while unknown. A spot line's
   * is its value less the dollars it cost, which can be negative.
   */
  earnedUsd?: bigint
  /** The earned figures are unknown only until the burns they wait on are seen mined. */
  earnedPending: boolean
}

/**
 * A line's figures. `moves` may hold any holding's: the line counts those of its token's holdings.
 * A price kept through a failed read still values the shares.
 */
export function selectHoldingFigures(
  line: Pick<HoldingLine, "l2Token" | "holdingIds" | "kind">,
  price: QueryState<HoldingPrice>,
  balances: RecordSet<BalanceEntry>,
  scope: string,
  moves: readonly LedgerMove[],
  burns: ReadonlyMap<string, LedgerBurn>,
): HoldingFigures {
  const shares = heldShares(balances, scope, line.l2Token)
  const read = price.status === "ready" ? price.value : undefined
  const value = shares !== undefined && read ? holdingValue(shares, read) : undefined
  const spot = line.kind === "spot"
  const ledger = holdingLedger(lineMoves(moves, line.holdingIds), burns, spot ? "base" : "asset")
  /** What the shares earned, with their value counted by `worth`; unknown until both are read. */
  const earnedAs = (worth: (assets: bigint, read: HoldingPrice) => bigint) =>
    shares !== undefined && value !== undefined && read
      ? holdingEarned(ledger, worth(value, read), shares, read.shareDecimals)
      : undefined
  const earned = spot ? undefined : earnedAs((assets) => assets)
  const earnedUsd = spot
    ? earnedAs(assetUsd)
    : earned === undefined || !read
    ? undefined
    : assetUsd(earned, read)
  return {
    ...(shares === undefined ? {} : { shares }),
    ...(read?.rate === undefined ? {} : { rate: read.rate }),
    ...(value === undefined ? {} : { value }),
    ...(earned === undefined ? {} : { earned }),
    ...(earnedUsd === undefined ? {} : { earnedUsd }),
    earnedPending: holdingEarnedPending(ledger),
  }
}
