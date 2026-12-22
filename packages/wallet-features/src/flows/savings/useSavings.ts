import {
  UNREAD,
  type HoldingPrice,
  type After,
  type openMoves,
  type ReadonlyStore,
  type Session,
} from "@obsidion/front-core/headless"
import { useAfter, useStore } from "@obsidion/front-core/react"
import { useMemo } from "react"
import {
  selectHoldingPrices,
  selectSavingsListed,
  selectSavingsTokens,
  type SavingsLine,
} from "@obsidion/front-core/headless"
import { selectSavingsShown } from "../../savings/savingsShown"

const SHOWN_AFTER: After = { firstBalance: true }

export function useSavings({
  milestones,
  savingsLine,
}: Pick<Session, "milestones" | "savingsLine">): SavingsLine & { available: boolean } {
  const shown = useAfter(milestones, SHOWN_AFTER)
  const line = useStore(savingsLine)
  return { available: selectSavingsShown(line, shown), ...line }
}

export function useSavingsTokens({
  moveCommands,
  page,
}: Pick<Session, "moveCommands" | "page">): ReadonlyMap<string, string> | undefined {
  const holdings = useStore(moveCommands ? page.chain.holdings : UNREAD)
  const listed = page.config.holdings
  return useMemo(() => selectSavingsTokens(holdings, listed), [holdings, listed])
}

export function useSavingsAvailable({
  page,
  savingsLine,
}: Pick<Session, "page" | "savingsLine">): boolean {
  const listed = useStore(page.chain.holdings, (s) => selectSavingsListed(s, page.config.holdings))
  const held = useStore(savingsLine, (s) => s.lines.length > 0)
  return listed || held
}

export function useHoldingPrices({
  moveCommands,
  page,
}: Pick<Session, "moveCommands" | "page">): ReadonlyMap<string, HoldingPrice> {
  const holdings = useStore(moveCommands ? page.chain.holdings : UNREAD)
  const prices = useStore(moveCommands ? page.chain.savingsPrices : UNREAD)
  return useMemo(() => selectHoldingPrices(holdings, prices), [holdings, prices])
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    moveCommands: ReturnType<typeof openMoves> | null
    savingsLine: ReadonlyStore<SavingsLine>
  }
}
