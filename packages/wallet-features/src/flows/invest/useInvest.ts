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

const SHOWN_AFTER: After = { firstBalance: true }

export const investOpen = (
  listed: readonly string[] | undefined,
  line: Pick<InvestLine, "lines">,
): boolean => !!listed?.length || line.lines.length > 0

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

export function useInvestTokens({
  moveCommands,
  page,
}: Pick<Session, "moveCommands" | "page">): ReadonlySet<string> | undefined {
  return useStore(moveCommands ? page.chain.spotHoldings : UNREAD, selectInvestTokens)
}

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

export function useInvestingAssets({
  moveCommands,
  page,
}: Pick<Session, "moveCommands" | "page">): InvestingAssets {
  const assets = useStore(moveCommands ? page.chain.spotHoldings : UNREAD, selectInvestingAssets)
  return moveCommands ? assets : NO_INVESTING_ASSETS
}

export function useLandingAssets(
  session: Pick<Session, "moveCommands" | "page">,
): readonly SpotAsset[] | undefined {
  const assets = useSpotAssets(session)
  return session.moveCommands ? assets : NO_ASSETS
}
