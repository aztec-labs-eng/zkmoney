import {
  UNREAD,
  selectInvestTokens,
  type After,
  type InvestLine,
  type ReadonlyStore,
  type Session,
} from "@obsidion/front-core/headless"
import { useAfter, useStore } from "@obsidion/front-core/react"
import { selectAssetUnits, type AssetUnits } from "./investView"

/** Invest's figures show after the first balance, as Savings' do. */
const SHOWN_AFTER: After = { firstBalance: true }

/**
 * The session's Invest for a view: its assets, each with the units held and their worth.
 * `available`: the account sees an asset, so Invest counts toward its totals.
 */
export function useInvest({
  milestones,
  investLine,
}: Pick<Session, "milestones" | "investLine">): InvestLine & { available: boolean } {
  const shown = useAfter(milestones, SHOWN_AFTER)
  const line = useStore(investLine)
  return { ...line, available: shown && line.lines.length > 0 }
}

/** The L1 token of each investing asset, in lowercase; undefined for a visitor and until read. */
export function useInvestTokens({
  moveCommands,
  page,
}: Pick<Session, "moveCommands" | "page">): ReadonlySet<string> | undefined {
  return useStore(moveCommands ? page.chain.spotHoldings : UNREAD, selectInvestTokens)
}

/** The symbol each investing asset's L1 token counts in; undefined for a visitor and until read. */
export function useAssetUnits({
  moveCommands,
  page,
}: Pick<Session, "moveCommands"> & {
  page: {
    chain: Pick<Session["page"]["chain"], "spotHoldings">
    config: { investCopy: Readonly<Record<string, { symbol: string } | undefined>> }
  }
}): AssetUnits | undefined {
  const { investCopy } = page.config
  return useStore(moveCommands ? page.chain.spotHoldings : UNREAD, (assets) =>
    selectAssetUnits(assets, investCopy),
  )
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    investLine: ReadonlyStore<InvestLine>
  }
}
