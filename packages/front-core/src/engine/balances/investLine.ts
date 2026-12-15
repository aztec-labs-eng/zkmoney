import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { bestEffort } from "@obsidion/core/errors"
import type { SpotHolding } from "@obsidion/core/oxide"
import type { ObsidionAccount } from "@obsidion/sdk"
import { USD_PRICE_DECIMALS, type AssetPrice, type AssetPrices } from "../prices/assetPrices"
import type { QueryEntry, QueryFactory, QueryState } from "../runtime/query"
import type { Service } from "../runtime/service"
import type { RecordSet } from "../store/persistentStore"
import { derived, memoryStore, type ReadonlyStore } from "../store/store"
import { rescale } from "../../utils/rescale"
import { balanceScope, type BalanceEntry } from "./balances"
import { heldShares } from "./holdings"

/**
 * A spot holding with what its screens read of its token and portal: the token's decimals, which
 * its units and its value are read at, and the most one deposit or withdrawal moves, in base units.
 */
export type SpotAsset = SpotHolding & { decimals: number; txAmountCap: bigint }

/** An asset's dollar price read: its price, or `failed` when its read failed with no earlier one. */
export type SpotPriceRead = (AssetPrice & { asset: SpotAsset }) | { asset: SpotAsset; failed: true }

/** How often the assets' prices are read again while a view shows them. */
const SPOT_PRICES_EVERY_MS = 60_000

/**
 * The dollar price of each of `assets`, each read on its own: an asset whose read fails keeps its
 * earlier price, or reads `failed`, and the others keep theirs.
 */
export function spotPrices(
  query: QueryFactory,
  assets: QueryEntry<readonly SpotAsset[]>,
  prices: Pick<AssetPrices, "price">,
): QueryEntry<readonly SpotPriceRead[]> {
  return query<[], readonly SpotPriceRead[]>("spotPrices", {
    load: async (signal) =>
      Promise.all(
        (await assets.read(signal)).map(async (asset): Promise<SpotPriceRead> => {
          const entry = prices.price(asset.price.coin)
          const read = await bestEffort("price.unavailable", entry.read(signal))
          signal.throwIfAborted()
          const kept = entry.get()
          const price = read ?? (kept.status === "ready" ? kept.value : undefined)
          return price ? { ...price, asset } : { asset, failed: true }
        }),
      ),
    poll: SPOT_PRICES_EVERY_MS,
  })()
}

/** `units` of a token with `decimals`, in dollars at `DEFAULT_DECIMALS`. */
export const spotUsd = (units: bigint, decimals: number, price: Pick<AssetPrice, "usd">): bigint =>
  rescale(units * price.usd, decimals + USD_PRICE_DECIMALS, DEFAULT_DECIMALS)

/** One investing asset the profile lists or the account still holds, with what is read of it. */
export interface InvestLineFigures {
  asset: SpotAsset
  /** The profile no longer lists the asset: the account holds some, and can only withdraw it. */
  delisted?: true
  /** The units held, in the token's base units; absent until read. */
  units?: bigint
  /** One whole token's dollar price; absent until read. */
  price?: AssetPrice
  /** What the units are worth, in dollars at `DEFAULT_DECIMALS`; absent while unread or unpriced. */
  value?: bigint
}

export interface InvestLine {
  /** The listed assets, in the profile's order, then each delisted asset the account holds. */
  lines: InvestLineFigures[]
  /** The assets and the units of each are read. */
  hydrated: boolean
  /** The assets' read failed, with none read before. */
  failed: boolean
}

/** A visitor's: it holds no investing asset. */
export const NO_INVEST: ReadonlyStore<InvestLine> = memoryStore<InvestLine>({
  lines: [],
  hydrated: false,
  failed: false,
}).readonly

const ready = <T>(state: QueryState<T>): T | undefined =>
  state.status === "ready" ? state.value : undefined

/**
 * The investing assets `listed` names, in its order, then each other asset the account holds, from
 * what is already read.
 */
export function selectInvestLine(
  listed: readonly string[] | undefined,
  assets: QueryState<readonly SpotAsset[]>,
  prices: QueryState<readonly SpotPriceRead[]>,
  balances: RecordSet<BalanceEntry>,
  scope: string | undefined,
): InvestLine {
  const all = ready(assets) ?? []
  const unitsOf = (asset: SpotAsset) =>
    scope === undefined ? undefined : heldShares(balances, scope, asset.l2Token)
  const shown = (listed ?? []).flatMap((id) => all.find((asset) => asset.id === id) ?? [])
  const figures = (asset: SpotAsset): InvestLineFigures => {
    const units = unitsOf(asset)
    const read = ready(prices)?.find((p) => p.asset.id === asset.id)
    const price = read && !("failed" in read) ? { usd: read.usd, at: read.at } : undefined
    return {
      asset,
      ...(units === undefined ? {} : { units }),
      ...(price ? { price } : {}),
      ...(units !== undefined && price ? { value: spotUsd(units, asset.decimals, price) } : {}),
    }
  }
  const kept = all.filter((asset) => !shown.includes(asset) && (unitsOf(asset) ?? 0n) > 0n)
  return {
    lines: [
      ...shown.map(figures),
      ...kept.map((asset): InvestLineFigures => ({ ...figures(asset), delisted: true })),
    ],
    hydrated: assets.status === "ready" && shown.every((asset) => unitsOf(asset) !== undefined),
    failed: assets.status === "failed",
  }
}

/**
 * What the investing assets are worth together, at `DEFAULT_DECIMALS`. Undefined until the lines
 * are hydrated, and while a line with units is unpriced, since its units must never count as
 * nothing.
 */
export function investTotal(invest: InvestLine): bigint | undefined {
  if (!invest.hydrated) return undefined
  let total = 0n
  for (const { units, value } of invest.lines) {
    if (value !== undefined) total += value
    else if (units !== 0n) return undefined
  }
  return total
}

/** The L1 token of each investing asset, in lowercase; undefined until the assets are read. */
export const selectInvestTokens = (
  assets: QueryState<readonly SpotHolding[]>,
): ReadonlySet<string> | undefined => {
  const all = ready(assets)
  return all && new Set(all.map((asset) => asset.held.underlying.toLowerCase()))
}

/** The id of each investing asset; undefined until the assets are read. */
export const selectInvestIds = (
  assets: QueryState<readonly SpotHolding[]>,
): ReadonlySet<string> | undefined => {
  const all = ready(assets)
  return all && new Set(all.map((asset) => asset.id))
}

/** What the Invest line reads of its page. */
export interface InvestPage {
  config: { network: string | undefined; invest: readonly string[] | undefined }
  chain: { spotAssets: QueryEntry<readonly SpotAsset[]> }
  spotPrices: QueryEntry<readonly SpotPriceRead[]>
}

/** The session's Invest, rebuilt as its assets, their prices and its balances change. */
export function investLine(
  page: InvestPage,
  account: Service<ObsidionAccount>,
  balances: { view: ReadonlyStore<RecordSet<BalanceEntry>> },
): ReadonlyStore<InvestLine> {
  return derived(
    [page.chain.spotAssets, page.spotPrices, balances.view, account] as const,
    (assets, prices, balances, owner) =>
      selectInvestLine(
        page.config.invest,
        assets,
        prices,
        balances,
        owner.status === "ready"
          ? balanceScope(page.config.network, owner.value.getCompleteAddress().toString())
          : undefined,
      ),
  )
}
