// The account's Invest: the Session's Invest line and the page's price reads, as the app reads them.
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { SipaIntentName } from "@obsidion/core/oxide"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  derived,
  memoryStore,
  tagPresentationPendingOf,
  type AssetMarkets,
  type AssetPrices,
  type DepositTokens,
  type InvestLine,
  type InvestLineFigures,
  type Milestones,
  type QueryEntry,
  type QueryFactory,
  type QueryState,
  type ReadonlyStore,
  type SpotAsset,
  type SpotPriceRead,
} from "@obsidion/front-core/headless"
import type { AssetWords } from "@obsidion/config-client"
import type { ActionState } from "@obsidion/wallet-features/actionGate"
import { selectInvestCoins } from "@obsidion/wallet-features/flows/deposit/investDeposit"
import { selectInvestActions } from "@obsidion/wallet-features/flows/invest/investActions"
import {
  chartPointView,
  dayMove,
  priceUsd,
  selectChartView,
  selectMarketView,
} from "@obsidion/wallet-features/flows/invest/investView"
import {
  nameClaimPending,
  registrationDepositOwed,
  type OpenRegistrationReads,
} from "@obsidion/wallet-features/flows/registration/openRegistration"
import { assetSymbol } from "@obsidion/wallet-features/flows/token/assetUnits"
import { assetFigure } from "@obsidion/wallet-features/format"
import { tokenName } from "@obsidion/wallet-features/token/tokenName"
import type {
  EngineInvest,
  EngineInvestLine,
  InvestChart,
  InvestMarket,
  InvestTimeframe,
} from "../protocol/invest"

/** How often the assets' day changes are read again while the app reads Invest. */
const DAY_CHANGES_EVERY_MS = 60_000

/**
 * Each investing asset's change over a day, in hundredths of a percent, by asset id. An asset
 * whose read fails is left out, and the others keep theirs, as front-core's `spotPrices` does.
 */
export function dayChanges(
  query: QueryFactory,
  assets: QueryEntry<readonly SpotAsset[]>,
  prices: Pick<AssetPrices, "dayChange">,
): QueryEntry<ReadonlyMap<string, number>> {
  return query<[], ReadonlyMap<string, number>>("investDayChanges", {
    load: async (signal) => {
      const read = await Promise.all(
        (
          await assets.read(signal)
        ).map(async ({ id, price }) => {
          const change = await bestEffort(
            "price.unavailable",
            prices.dayChange(price.coin).read(signal),
          )
          return change === undefined ? [] : [[id, change] as const]
        }),
      )
      return new Map(read.flat())
    },
    poll: DAY_CHANGES_EVERY_MS,
  })()
}

/**
 * One asset's line as the web's Invest page shows it: its words, its units and their worth, and
 * its price with the day's move. `priceFailed`: its price read failed with none held.
 */
export function selectInvestLine(
  { asset, delisted, units, value, price }: InvestLineFigures,
  words: Readonly<Record<string, AssetWords>>,
  change: number | undefined,
  priceFailed: boolean,
): EngineInvestLine {
  const symbol = assetSymbol(words, asset.id)
  const said = delisted ? undefined : words[asset.id]
  return {
    id: asset.id,
    symbol,
    ...(said && {
      words: {
        name: said.name,
        // As the web's asset page reads it: the description in place of `about` when there is one.
        about: said.description ?? said.about,
        priceFrom: said.priceFrom,
        risk: said.risk,
      },
    }),
    ...(delisted && { delisted }),
    decimals: asset.decimals,
    ...(units !== undefined && {
      units: units.toString(),
      unitsText: assetFigure(units, asset.decimals, symbol),
    }),
    ...(value !== undefined && { value: { atomic: value.toString(), decimals: DEFAULT_DECIMALS } }),
    ...(price && { price: priceUsd(price.usd) }),
    ...(price && change !== undefined && { move: dayMove(price, change) }),
    ...(!price && priceFailed && { priceFailed: true as const }),
  }
}

/**
 * Where the account stands for a deposit into Invest, as the web reads it: what Invest's Deposit
 * reads, as wallet-features' `useActionState` reads it, and `settling` for Add money, which lists
 * no investing asset while the account owes its registration or its @tag still shows as pending.
 */
export type InvestDepositGate = Pick<ActionState, "named" | "claimPending" | "depositOwed"> & {
  settling: boolean
}

/** The account's {@link InvestDepositGate}, kept current. */
export function investDepositGate(
  session: OpenRegistrationReads,
): ReadonlyStore<InvestDepositGate> {
  const { identity, registrations, sipaDeposits, withdrawals } = session
  return derived(
    [identity, registrations.view, sipaDeposits.view, withdrawals.list] as const,
    ({ value: wallet }, records) => {
      const depositOwed = registrationDepositOwed(session)
      return {
        named: !wallet || !!wallet.handle,
        claimPending: nameClaimPending(session),
        depositOwed,
        settling: depositOwed || tagPresentationPendingOf(records, wallet),
      }
    },
  )
}

/** What Invest's Deposit and Add money read of the deposit tokens. */
type InvestDepositTokens = Pick<DepositTokens, "options" | "offered">

/** The ids of the assets whose price read failed with no earlier price held. */
const failedPrices = (read: QueryState<readonly SpotPriceRead[]>): ReadonlySet<string> =>
  new Set(
    read.status === "ready"
      ? read.value.flatMap((p) => ("failed" in p ? [p.asset.id] : []))
      : read.status === "failed"
      ? ["*"]
      : [],
  )

/**
 * The account's Invest as the web's Invest page reads it. It is available once the first balance
 * is read and the profile lists an asset or the account holds one, as wallet-features'
 * `investOpen` decides; that check sits in a hook file, which the page can't load. Each line's
 * Deposit, Withdraw and Add money coin follow the web's.
 */
export function selectInvestView(
  line: InvestLine,
  prices: QueryState<readonly SpotPriceRead[]>,
  changes: QueryState<ReadonlyMap<string, number>>,
  firstBalance: boolean,
  listed: readonly string[] | undefined,
  words: Readonly<Record<string, AssetWords>>,
  tokens: InvestDepositTokens | undefined,
  gate: InvestDepositGate,
): EngineInvest {
  const failed = failedPrices(prices)
  const changeOf = (id: string) => (changes.status === "ready" ? changes.value.get(id) : undefined)
  const coins = tokens ? selectInvestCoins(line.lines, tokens, tokens.offered, gate.settling) : []
  return {
    available: firstBalance && (!!listed?.length || line.lines.length > 0),
    complete: line.hydrated,
    failed: line.failed,
    lines: line.lines.map((figures) => {
      const { deposit, withdraw } = selectInvestActions(figures, tokens, gate)
      const coin = coins.find((c) => c.asset.id === figures.asset.id)?.coin
      return {
        ...selectInvestLine(
          figures,
          words,
          changeOf(figures.asset.id),
          failed.has("*") || failed.has(figures.asset.id),
        ),
        ...(deposit && { deposit }),
        ...(withdraw && { withdraw: true as const }),
        ...(coin && { coin: { symbol: coin.symbol, name: tokenName(coin.symbol) } }),
      }
    }),
  }
}

/** The page's reads Invest shows. */
export interface InvestReads {
  spotAssets: QueryEntry<readonly SpotAsset[]>
  spotPrices: QueryEntry<readonly SpotPriceRead[]>
  assetPrices: AssetPrices
  assetMarkets: AssetMarkets
  dayChanges: QueryEntry<ReadonlyMap<string, number>>
  now(): number
}

/** The investing asset `id`, as the deployment names it. */
async function assetOf(reads: Pick<InvestReads, "spotAssets">, id: string) {
  const asset = (await reads.spotAssets.read()).find((a) => a.id === id)
  if (!asset) throw new WalletError("invariant", `no investing asset ${id}`)
  return asset
}

/** The chart of the asset `id` over `timeframe`, each point as the web's chart shows it scrubbed. */
export async function investChart(
  reads: Pick<InvestReads, "spotAssets" | "assetPrices" | "now">,
  { id, timeframe }: { id: string; timeframe: InvestTimeframe },
): Promise<InvestChart> {
  const asset = await assetOf(reads, id)
  const entry = reads.assetPrices.chart(asset.price.coin, timeframe)
  await bestEffort("price.unavailable", entry.read())
  const chart = selectChartView(entry.get())
  if (chart === undefined || chart === "failed") return { failed: true }
  const today = reads.now()
  return {
    direction: chart.direction,
    points: chart.prices.flatMap((usd, index) => {
      const point = chartPointView(chart, index, timeframe, today)
      return point ? [{ usd: usd.toString(), ...point }] : []
    }),
  }
}

/** The asset `id`'s market figures; null when it names no market or they can't be read. */
export async function investMarket(
  reads: Pick<InvestReads, "spotAssets" | "assetMarkets">,
  words: Readonly<Record<string, AssetWords>>,
  { id }: { id: string },
): Promise<InvestMarket | null> {
  const asset = await assetOf(reads, id)
  if (!asset.market) return null
  const entry = reads.assetMarkets(asset.market.id)
  await bestEffort("price.unavailable", entry.read())
  return selectMarketView(entry.get(), assetSymbol(words, id)) ?? null
}

/** The Invest view's Store, which holds `available` back until the first balance is read. */
export function openInvest(
  milestones: Pick<Milestones, "after">,
  line: ReadonlyStore<InvestLine>,
  reads: Pick<InvestReads, "spotPrices" | "dayChanges"> & {
    depositTokens(intent: SipaIntentName): QueryEntry<DepositTokens>
  },
  gate: ReadonlyStore<InvestDepositGate>,
  listed: readonly string[] | undefined,
  words: Readonly<Record<string, AssetWords>>,
): { view: ReadonlyStore<EngineInvest>; close(): void } {
  const firstBalance = memoryStore(false)
  const closed = new AbortController()
  void milestones.after({ firstBalance: true }, closed.signal).then((read) => {
    if (read) firstBalance.set(true)
  })
  return {
    view: derived(
      [
        line,
        reads.spotPrices,
        reads.dayChanges,
        firstBalance.readonly,
        reads.depositTokens("deposit"),
        gate,
      ] as const,
      (invest, prices, changes, read, tokens, account) =>
        selectInvestView(
          invest,
          prices,
          changes,
          read,
          listed,
          words,
          tokens.status === "ready" ? tokens.value : undefined,
          account,
        ),
    ),
    close: () => closed.abort(),
  }
}
