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

export type SpotAsset = SpotHolding & { decimals: number; txAmountCap: bigint }

export type SpotPriceRead = (AssetPrice & { asset: SpotAsset }) | { asset: SpotAsset; failed: true }

const SPOT_PRICES_EVERY_MS = 60_000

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

export const spotUsd = (units: bigint, decimals: number, price: Pick<AssetPrice, "usd">): bigint =>
  rescale(units * price.usd, decimals + USD_PRICE_DECIMALS, DEFAULT_DECIMALS)

export interface InvestLineFigures {
  asset: SpotAsset
  delisted?: true
  units?: bigint
  price?: AssetPrice
  value?: bigint
  priceFailed?: true
}

export interface InvestLine {
  lines: InvestLineFigures[]
  hydrated: boolean
  failed: boolean
}

export const NO_INVEST: ReadonlyStore<InvestLine> = memoryStore<InvestLine>({
  lines: [],
  hydrated: false,
  failed: false,
}).readonly

const ready = <T>(state: QueryState<T>): T | undefined =>
  state.status === "ready" ? state.value : undefined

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
      ...(price || prices.status === "pending" ? {} : { priceFailed: true as const }),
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

export function investTotal(invest: InvestLine): bigint | undefined {
  if (!invest.hydrated) return undefined
  let total = 0n
  for (const { units, value } of invest.lines) {
    if (value !== undefined) total += value
    else if (units !== 0n) return undefined
  }
  return total
}

export const selectInvestTokens = (
  assets: QueryState<readonly SpotHolding[]>,
): ReadonlySet<string> | undefined => {
  const all = ready(assets)
  return all && new Set(all.map((asset) => asset.held.underlying.toLowerCase()))
}

export interface InvestPage {
  config: { network: string | undefined; invest: readonly string[] | undefined }
  chain: { spotAssets: QueryEntry<readonly SpotAsset[]> }
  spotPrices: QueryEntry<readonly SpotPriceRead[]>
}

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
