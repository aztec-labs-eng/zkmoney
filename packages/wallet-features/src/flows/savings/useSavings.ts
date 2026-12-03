import {
  memoryStore,
  type HoldingPrice,
  type After,
  type openMoves,
  type QueryState,
  type ReadonlyStore,
  type Session,
} from "@obsidion/front-core/headless"
import { useAfter, useStore } from "@obsidion/front-core/react"
import { useMemo, useState } from "react"
import {
  selectHoldingPrices,
  selectSavingsListed,
  selectSavingsPortals,
  type SavingsLine,
} from "@obsidion/front-core/headless"
import { selectSavingsShown } from "../../savings/savingsShown"

/** The Savings surfaces show after the first balance. */
const SHOWN_AFTER: After = { firstBalance: true }

/**
 * The session's Savings for a view: its lines, each valued at its vault's price, and whether
 * Savings shows. It shows once the first balance is in, where the account has a line.
 */
export function useSavings({
  milestones,
  savingsLine,
}: Pick<Session, "milestones" | "savingsLine">): SavingsLine & { available: boolean } {
  const shown = useAfter(milestones, SHOWN_AFTER)
  const line = useStore(savingsLine)
  return { available: selectSavingsShown(line, shown), ...line }
}

/** A holdings read that stays pending, for a visitor, built per mount. */
const noHoldings = () =>
  memoryStore<QueryState<never>>({ status: "pending", refreshing: false }).readonly

/**
 * The holding a deposit swept through each portal lands in, once the deployment is read; pending
 * for a visitor.
 */
export function useSavingsPortals({
  moveCommands,
  page,
}: Pick<Session, "moveCommands" | "page">): ReadonlyMap<string, string> | undefined {
  const [none] = useState(noHoldings)
  const holdings = useStore(moveCommands ? page.chain.holdings : none)
  const listed = page.config.holdings
  return useMemo(() => selectSavingsPortals(holdings, listed), [holdings, listed])
}

/** Whether the nav offers Savings: the wallet lists a holding, or the account has a line. */
export function useSavingsAvailable({
  page,
  savingsLine,
}: Pick<Session, "page" | "savingsLine">): boolean {
  const listed = useStore(page.chain.holdings, (s) => selectSavingsListed(s, page.config.holdings))
  const held = useStore(savingsLine, (s) => s.lines.length > 0)
  return listed || held
}

/** Each holding's price by id; a visitor has none. */
export function useHoldingPrices({
  moveCommands,
  page,
}: Pick<Session, "moveCommands" | "page">): ReadonlyMap<string, HoldingPrice> {
  const [none] = useState(noHoldings)
  const holdings = useStore(moveCommands ? page.chain.holdings : none)
  const prices = useStore(moveCommands ? page.chain.savingsPrices : none)
  return useMemo(() => selectHoldingPrices(holdings, prices), [holdings, prices])
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    moveCommands: ReturnType<typeof openMoves> | null
    savingsLine: ReadonlyStore<SavingsLine>
  }
}
