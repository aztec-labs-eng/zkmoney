import {
  UNREAD,
  selectInvestTokens,
  type After,
  type InvestLine,
  type ReadonlyStore,
  type Session,
} from "@obsidion/front-core/headless"
import { useAfter, useStore } from "@obsidion/front-core/react"

/** Invest's figures show after the first balance, as Savings' do. */
const SHOWN_AFTER: After = { firstBalance: true }

/**
 * The session's Invest for a view: its assets, each with the units held and their worth.
 * `available`: the profile lists an asset or the account holds a delisted one, so Invest counts
 * toward the account's totals, which stay unknown until its lines are read.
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
  return { ...line, available: shown && (!!page.config.invest?.length || line.lines.length > 0) }
}

/** The L1 token of each investing asset, in lowercase; undefined for a visitor and until read. */
export function useInvestTokens({
  moveCommands,
  page,
}: Pick<Session, "moveCommands" | "page">): ReadonlySet<string> | undefined {
  return useStore(moveCommands ? page.chain.spotHoldings : UNREAD, selectInvestTokens)
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    investLine: ReadonlyStore<InvestLine>
  }
}
