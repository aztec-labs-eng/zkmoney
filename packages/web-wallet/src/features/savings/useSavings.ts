import type { DeploymentHoldings } from "@obsidion/core/oxide"
import {
  memoryStore,
  savingsHolding,
  useAfter,
  useStore,
  type After,
  type QueryState,
} from "@obsidion/front-core"
import { useCallback } from "react"
import { useSession } from "../../session/session"
import { selectMoveSharePrice, type SavingsLine } from "./savingsLine"

/** The Savings surfaces show after the first balance. */
const SHOWN_AFTER: After = { firstBalance: true }

/**
 * The session's Savings for a view: its line, valued at the vault's price, and whether Savings
 * shows. It shows once the first balance is in, where the account has a Sky line.
 */
export function useSavings(): SavingsLine & { available: boolean } {
  const { milestones, savingsLine } = useSession()
  const shown = useAfter(milestones, SHOWN_AFTER)
  const line = useStore(savingsLine)
  return { available: shown && !!line.line, ...line }
}

const NO_HOLDINGS = memoryStore<QueryState<never>>({ status: "pending" }).readonly

const skyAsset = (listed: readonly string[] | undefined) => (s: QueryState<DeploymentHoldings>) =>
  s.status === "ready" ? savingsHolding(s.value, listed)?.held.underlying ?? null : undefined

/** The Savings asset once the deployment is read; null where it has none; pending for a visitor. */
export function useSavingsAsset(): string | null | undefined {
  const { moveCommands, page } = useSession()
  return useStore(moveCommands ? page.chain.holdings : NO_HOLDINGS, skyAsset(page.config.holdings))
}

/** Whether the pinned deployment has Sky savings: what shows the Savings surfaces. */
export function useSavingsAvailable(): boolean {
  const { page } = useSession()
  return useStore(page.chain.holdings, (s) => skyAsset(page.config.holdings)(s) != null)
}

/** Values a move's shares at its own holding's share price; a visitor has none. */
export function useMoveSharePrice(): (holdingId: string) => bigint | undefined {
  const { moveCommands, page } = useSession()
  const holdings = useStore(moveCommands ? page.chain.holdings : NO_HOLDINGS)
  const prices = useStore(moveCommands ? page.chain.savingsPrices : NO_HOLDINGS)
  return useCallback(
    (holdingId) => selectMoveSharePrice(holdings, prices, holdingId),
    [holdings, prices],
  )
}
