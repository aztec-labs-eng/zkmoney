import { useMemo } from "react"
import {
  UNREAD,
  derived,
  selectInvestTokens,
  type After,
  type AssetPrices,
  type InvestLineFigures,
  type InvestLine,
  type QueryState,
  type ReadonlyStore,
  type Session,
  type SpotAsset,
  type SpotPriceRead,
  type ChainReads,
  type QueryEntry,
} from "@obsidion/front-core/headless"
import { useAfter, useStore } from "@obsidion/front-core/react"
import { NO_INVESTING_ASSETS, selectInvestingAssets, type InvestingAssets } from "./investAsset"

/** Invest's figures show after the first balance, as Savings' do. */
const SHOWN_AFTER: After = { firstBalance: true }

/** Whether Invest has an asset to show: one the profile lists, or a delisted one the account holds. */
export const investOpen = (
  listed: readonly string[] | undefined,
  line: Pick<InvestLine, "lines">,
): boolean => !!listed?.length || line.lines.length > 0

/**
 * The session's Invest for a view: its assets, each with the units held and their worth.
 * `available`: Invest is open, so it counts toward the account's totals, which stay unknown until
 * its lines are read.
 */
export function useInvest({
  milestones,
  investLine,
  page,
}: Pick<Session, "milestones" | "investLine"> & {
  page: { config: { invest: readonly string[] | undefined } }
}): InvestLine & { available: boolean } {
  const shown = useAfter(milestones, SHOWN_AFTER)
  const line = useStore(investLine)
  return { ...line, available: shown && investOpen(page.config.invest, line) }
}

/**
 * What the Investments preview reads: every investing asset with its decimals, and their prices,
 * each in one load.
 */
export function useInvestPreviewReads({
  page,
}: {
  page: {
    chain: Pick<ChainReads, "spotAssets">
    spotPrices: QueryEntry<readonly SpotPriceRead[]>
  }
}): {
  assets: QueryState<readonly SpotAsset[]>
  prices: QueryState<readonly SpotPriceRead[]>
} {
  return { assets: useStore(page.chain.spotAssets), prices: useStore(page.spotPrices) }
}

/** The day's price change of each line's asset, at the line's index, as its reads stand. */
export function useDayChanges(
  { assetPrices }: { assetPrices: Pick<AssetPrices, "dayChange"> },
  lines: readonly Pick<InvestLineFigures, "asset">[],
): readonly QueryState<number>[] {
  const coins = lines.map((line) => line.asset.price.coin).join(" ")
  const changes = useMemo(
    () =>
      derived(
        coins
          .split(" ")
          .filter(Boolean)
          .map((coin) => assetPrices.dayChange(coin)),
        (...states: readonly QueryState<number>[]) => states,
      ),
    [assetPrices, coins],
  )
  return useStore(changes)
}

/** The L1 token of each investing asset, in lowercase; undefined for a visitor and until read. */
export function useInvestTokens({
  moveCommands,
  page,
}: Pick<Session, "moveCommands" | "page">): ReadonlySet<string> | undefined {
  return useStore(moveCommands ? page.chain.spotHoldings : UNREAD, selectInvestTokens)
}

/**
 * Every investing asset the deployment reads, listed on Investments or not: Activity's asset
 * filter names its rows by it, and `useLandingAssets` finds where a deposit landed. Undefined for a
 * visitor and until read.
 */
export function useSpotAssets({
  moveCommands,
  page,
}: Pick<Session, "moveCommands" | "page">): readonly SpotAsset[] | undefined {
  return useStore(moveCommands ? page.chain.spotAssets : UNREAD, (assets) =>
    assets.status === "ready" ? assets.value : undefined,
  )
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    investLine: ReadonlyStore<InvestLine>
  }
}

const NO_ASSETS: readonly SpotAsset[] = []

/**
 * Every investing asset the wallet knows, read from the config and the deployment; none for a
 * Session that cannot invest.
 */
export function useInvestingAssets({
  moveCommands,
  page,
}: Pick<Session, "moveCommands" | "page">): InvestingAssets {
  const assets = useStore(moveCommands ? page.chain.spotHoldings : UNREAD, selectInvestingAssets)
  return moveCommands ? assets : NO_INVESTING_ASSETS
}

/**
 * The investing assets a deposit may land in: none for a Session that cannot invest, such as a
 * visitor's, so its deposits land in Wallet. Undefined until read.
 */
export function useLandingAssets(
  session: Pick<Session, "moveCommands" | "page">,
): readonly SpotAsset[] | undefined {
  const assets = useSpotAssets(session)
  return session.moveCommands ? assets : NO_ASSETS
}
