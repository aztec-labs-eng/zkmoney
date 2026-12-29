// The account's Invest: the Session's Invest line and the page's price reads, as the app reads them.
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { SipaIntentName } from "@obsidion/core/oxide"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  derived,
  memoryStore,
  tagPresentationPendingOf,
  until,
  type AssetMarkets,
  type AssetPrices,
  type BalanceView,
  type DepositTokens,
  type InvestLine,
  type InvestLineFigures,
  type Milestones,
  type QueryEntry,
  type QueryFactory,
  type QueryState,
  type ReadonlyStore,
  type SpotAsset,
} from "@obsidion/front-core/headless"
import type { AssetWords } from "@obsidion/config-client"
import type { ActionState } from "@obsidion/wallet-features/actionGate"
import { selectFigure, tokensSync } from "@obsidion/wallet-features/balanceFigure"
import { selectInvestCoins } from "@obsidion/wallet-features/flows/deposit/investDeposit"
import { selectInvestActions } from "@obsidion/wallet-features/flows/invest/investActions"
import {
  chartPointView,
  investOpen,
  lineFigure,
  priceUsd,
  selectChartView,
  selectDayMove,
  selectInvestFigure,
  selectMarketView,
  selectRangeMove,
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
  InvestFigure,
  InvestMarket,
  InvestTimeframe,
} from "../protocol/invest"

/** How long one price read may take. One with no answer by then fails, and its asset has no price. */
export const PRICE_READ_WAIT_MS = 10_000

/** `fetchImpl`, whose requests give up after `waitMs`, so a source that never answers has failed. */
export const fetchWithin =
  (waitMs: number, fetchImpl: typeof fetch = (...args) => fetch(...args)): typeof fetch =>
  (input, init) => {
    const late = AbortSignal.timeout(waitMs)
    const signal = init?.signal ? AbortSignal.any([init.signal, late]) : late
    return fetchImpl(input, { ...init, signal })
  }

/**
 * `entry`, whose `read` waits out a failed read until a later one lands. The assets' prices and day
 * moves read the assets through it, so assets that didn't load leave a price unread, not failed,
 * and it is read as soon as they land.
 */
export const onceRead = <T>(entry: QueryEntry<T>): QueryEntry<T> => ({
  ...entry,
  read: async (signal) => {
    const read = await until(entry, (s) => (s.status === "ready" ? s : undefined), signal)
    if (!read) throw new WalletError("aborted", `${entry.name} aborted`)
    return read.value
  },
})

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

/** How far the balances behind a figure are read: the account's sync and their reads this session. */
type BalancesRead = Pick<BalanceView, "syncing" | "readTokens">

/** Dollars at `DEFAULT_DECIMALS`, as the bridge carries them. */
const figureOf = (usd: bigint, final: boolean): InvestFigure => ({
  atomic: usd.toString(),
  decimals: DEFAULT_DECIMALS,
  complete: final,
})

/**
 * One asset's line as the web's Invest page shows it: its words, its units, their worth and how
 * they moved today, and its price. `change`: its day's change, once read.
 */
export function selectInvestLine(
  figures: InvestLineFigures,
  words: Readonly<Record<string, AssetWords>>,
  change: number | undefined,
  balances: BalancesRead,
): EngineInvestLine {
  const { asset, delisted, units, price, priceFailed } = figures
  const symbol = assetSymbol(words, asset.id)
  const said = delisted ? undefined : words[asset.id]
  const sync = tokensSync(balances, [asset.l2Token])
  // As the web's row: no units while the sync can still turn a zero into a holding.
  const held = selectFigure(units, sync).value
  const figure = lineFigure(figures, false, sync)
  const move =
    change === undefined
      ? undefined
      : selectDayMove([figures], [{ status: "ready", value: change, refreshing: false }])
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
    ...(units !== undefined && { units: units.toString() }),
    ...(held !== undefined && { unitsText: assetFigure(held, asset.decimals, symbol) }),
    ...(figure?.kind === "worth" && { worth: figureOf(figure.usd, figure.final) }),
    ...(figure?.kind === "unpriced" && { unpriced: true as const }),
    ...(price && { price: priceUsd(price.usd) }),
    ...(move && { move }),
    ...(priceFailed && { priceFailed }),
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

/**
 * The account's Invest as the web's Invest page reads it. It is open once wallet-features'
 * `investOpen` finds an asset to show, and available once the first balance is read too. Its total,
 * and each line's worth, move, Deposit, Withdraw and Add money coin, follow the web's.
 */
export function selectInvestView(
  line: InvestLine,
  changes: QueryState<ReadonlyMap<string, number>>,
  balances: BalancesRead,
  firstBalance: boolean,
  listed: readonly string[] | undefined,
  words: Readonly<Record<string, AssetWords>>,
  tokens: InvestDepositTokens | undefined,
  gate: InvestDepositGate,
): EngineInvest {
  const changeOf = (id: string) => (changes.status === "ready" ? changes.value.get(id) : undefined)
  const coins = tokens ? selectInvestCoins(line.lines, tokens, tokens.offered, gate.settling) : []
  const total = selectInvestFigure(line, balances)
  const open = investOpen(listed, line)
  return {
    open,
    available: firstBalance && open,
    complete: line.hydrated,
    failed: line.failed,
    ...(total.value !== undefined && { total: figureOf(total.value, total.state === "final") }),
    lines: line.lines.map((figures) => {
      const { deposit, withdraw } = selectInvestActions(figures, tokens, gate)
      const coin = coins.find((c) => c.asset.id === figures.asset.id)?.coin
      return {
        ...selectInvestLine(figures, words, changeOf(figures.asset.id), balances),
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
  assetPrices: AssetPrices
  assetMarkets: AssetMarkets
  spotPrices: QueryEntry<unknown>
  dayChanges: QueryEntry<ReadonlyMap<string, number>>
  now(): number
}

/**
 * Reads the investing assets again, and their prices and day moves, which failed with them.
 * Settles once the assets' read does, whether or not it failed.
 */
export async function readInvest({
  spotAssets,
  spotPrices,
  dayChanges,
}: Pick<InvestReads, "spotAssets" | "spotPrices" | "dayChanges">): Promise<void> {
  // The other two wait for the assets' new read.
  for (const entry of [spotAssets, spotPrices, dayChanges]) entry.refresh()
  await bestEffort("unknown", spotAssets.read())
}

/** The investing asset `id`, as the deployment names it. */
async function assetOf(reads: Pick<InvestReads, "spotAssets">, id: string) {
  const asset = (await reads.spotAssets.read()).find((a) => a.id === id)
  if (!asset) throw new WalletError("invariant", `no investing asset ${id}`)
  return asset
}

/**
 * The chart of the asset `id` over `timeframe`, each point as the web's chart shows it scrubbed,
 * and how the price moved over it, as the web's asset page says.
 */
export async function investChart(
  reads: Pick<InvestReads, "spotAssets" | "assetPrices" | "now">,
  { id, timeframe }: { id: string; timeframe: InvestTimeframe },
): Promise<InvestChart> {
  const { coin } = (await assetOf(reads, id)).price
  const entry = reads.assetPrices.chart(coin, timeframe)
  const price = reads.assetPrices.price(coin)
  const change = reads.assetPrices.dayChange(coin)
  await Promise.all([
    bestEffort("price.unavailable", entry.read()),
    bestEffort("price.unavailable", price.read()),
    // Only `1D` takes its move from the day's change; the others take it from the chart.
    timeframe === "1D" && bestEffort("price.unavailable", change.read()),
  ])
  const chart = selectChartView(entry.get())
  const move = selectRangeMove(price.get(), change.get(), chart, timeframe)
  if (chart === undefined || chart === "failed") return { failed: true, ...(move && { move }) }
  const today = reads.now()
  return {
    direction: chart.direction,
    points: chart.prices.flatMap((usd, index) => {
      const point = chartPointView(chart, index, timeframe, today)
      return point ? [{ usd: usd.toString(), ...point }] : []
    }),
    ...(move && { move }),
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
  balances: ReadonlyStore<BalancesRead>,
  reads: Pick<InvestReads, "dayChanges"> & {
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
        reads.dayChanges,
        balances,
        firstBalance.readonly,
        reads.depositTokens("deposit"),
        gate,
      ] as const,
      (invest, changes, balances, first, tokens, account) =>
        selectInvestView(
          invest,
          changes,
          balances,
          first,
          listed,
          words,
          tokens.status === "ready" ? tokens.value : undefined,
          account,
        ),
    ),
    close: () => closed.abort(),
  }
}
