import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { bestEffort } from "@obsidion/core/errors"
import type { SpotHolding } from "@obsidion/core/oxide"
import type { ObsidionAccount } from "@obsidion/sdk"
import { USD_PRICE_DECIMALS, type AssetPrice, type AssetPrices } from "../prices/assetPrices"
import type { QueryEntry, QueryFactory, QueryState } from "../runtime/query"
import type { Service } from "../runtime/service"
import type { WithdrawalRecord } from "../../core/services/bridge/types"
import { isMoveSettled, type MovePhase, type MoveRecord } from "../moves/moveTransition"
import type { RecordSet } from "../store/persistentStore"
import { derived, memoryStore, type ReadonlyStore } from "../store/store"
import { rescale } from "../../utils/rescale"
import { balanceScope, type BalanceEntry } from "./balances"
import { heldEntry, heldShares } from "./holdings"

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
  /**
   * The profile no longer lists the asset: the account holds some or has an order of it still
   * running, and can only withdraw or sell it.
   */
  delisted?: true
  /** The units held, in the token's base units; absent until read. */
  units?: bigint
  /** One whole token's dollar price; absent until read. */
  price?: AssetPrice
  /** What the units are worth, in dollars at `DEFAULT_DECIMALS`; absent while unread or unpriced. */
  value?: bigint
  /** The price read answered without a price for the asset. */
  priceFailed?: true
}

export interface InvestLine {
  /**
   * The listed assets, in the profile's order, then each delisted asset the account holds or has
   * an order of still running.
   */
  lines: InvestLineFigures[]
  /** The assets and the units of each are read. */
  hydrated: boolean
  /** The assets' read failed, with none read before. */
  failed: boolean
  /** When each asset's units were last read, ms, by asset id; absent while unread. */
  unitsReadAt: ReadonlyMap<string, number>
  /** The dollars buys spent that have yet to land in the units, at `DEFAULT_DECIMALS`. */
  arriving: bigint
}

/** A visitor's: it holds no investing asset. */
export const NO_INVEST: ReadonlyStore<InvestLine> = memoryStore<InvestLine>({
  lines: [],
  hydrated: false,
  failed: false,
  unitsReadAt: new Map(),
  arriving: 0n,
}).readonly

const ready = <T>(state: QueryState<T>): T | undefined =>
  state.status === "ready" ? state.value : undefined

/** The phases of an order that has not landed or ended: its row still offers what it waits on. */
const RUNNING: ReadonlySet<MovePhase> = new Set(["burning", "burned", "released", "depositSeen"])

/**
 * The dollars buys among `moves` spent that have yet to land: from when the burn leaves its source
 * until a read of the asset's units, by asset id in `unitsReadAt`, resolves after the claim.
 */
export function buysArriving(
  moves: readonly MoveRecord[],
  burns: readonly WithdrawalRecord[],
  unitsReadAt: ReadonlyMap<string, number> | undefined,
): bigint {
  const left = new Set(
    burns.flatMap((burn) =>
      burn.phase !== "submitting" && burn.phase !== "failed" ? [burn.localId] : [],
    ),
  )
  let total = 0n
  for (const move of moves) {
    if (!move.trade || move.direction !== "in" || move.replayedFrom !== undefined) continue
    const claimedAt = move.phase === "claimed" ? move.endTime : undefined
    const unread = claimedAt !== undefined && (unitsReadAt?.get(move.holdingId) ?? 0) < claimedAt
    const local = move.withdrawalLocalId
    if ((!isMoveSettled(move) || unread) && local !== undefined && left.has(local))
      total += move.amount
  }
  return total
}

/** The ids of the investing assets with an order still running among `moves`. */
export const tradingAssets = (moves: readonly MoveRecord[]): ReadonlySet<string> =>
  new Set(moves.flatMap((move) => (move.trade && RUNNING.has(move.phase) ? [move.holdingId] : [])))

/**
 * The investing assets `listed` names, in its order, then each other asset the account holds or
 * has an order of still running in `trading`, from what is already read.
 */
export function selectInvestLine(
  listed: readonly string[] | undefined,
  assets: QueryState<readonly SpotAsset[]>,
  prices: QueryState<readonly SpotPriceRead[]>,
  balances: RecordSet<BalanceEntry>,
  scope: string | undefined,
  trading: ReadonlySet<string> = new Set(),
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
  const kept = all.filter(
    (asset) => !shown.includes(asset) && ((unitsOf(asset) ?? 0n) > 0n || trading.has(asset.id)),
  )
  return {
    lines: [
      ...shown.map(figures),
      ...kept.map((asset): InvestLineFigures => ({ ...figures(asset), delisted: true })),
    ],
    hydrated: assets.status === "ready" && shown.every((asset) => unitsOf(asset) !== undefined),
    failed: assets.status === "failed",
    arriving: 0n,
    unitsReadAt: new Map(
      all.flatMap((asset) => {
        const at =
          scope === undefined ? undefined : heldEntry(balances, scope, asset.l2Token)?.readAt
        return at === undefined ? [] : [[asset.id, at] as const]
      }),
    ),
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

/** What the Invest line reads of its page. */
export interface InvestPage {
  config: { network: string | undefined; invest: readonly string[] | undefined }
  chain: { spotAssets: QueryEntry<readonly SpotAsset[]> }
  spotPrices: QueryEntry<readonly SpotPriceRead[]>
}

/**
 * The session's Invest, rebuilt as its assets, their prices, its balances, its orders and their
 * burns change.
 */
export function investLine(
  page: InvestPage,
  account: Service<ObsidionAccount>,
  balances: { view: ReadonlyStore<RecordSet<BalanceEntry>> },
  moves: { view: ReadonlyStore<RecordSet<MoveRecord>> },
  burns: ReadonlyStore<{ readonly records: readonly WithdrawalRecord[] }>,
): ReadonlyStore<InvestLine> {
  const trading = derived([moves.view] as const, (set) => tradingAssets(set.records))
  const line = derived(
    [page.chain.spotAssets, page.spotPrices, balances.view, account, trading] as const,
    (assets, prices, balances, owner, trading) =>
      selectInvestLine(
        page.config.invest,
        assets,
        prices,
        balances,
        owner.status === "ready"
          ? balanceScope(page.config.network, owner.value.getCompleteAddress().toString())
          : undefined,
        trading,
      ),
  )
  return derived([line, moves.view, burns] as const, (line, moves, burns) => ({
    ...line,
    arriving: buysArriving(moves.records, burns.records, line.unitsReadAt),
  }))
}
