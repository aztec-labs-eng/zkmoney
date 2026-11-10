import type { DeploymentHoldings } from "@obsidion/core/oxide"
import {
  memoryStore,
  savingsHolding,
  useAfter,
  useStore,
  type After,
  type QueryState,
} from "@obsidion/front-core"
import { useSession } from "../../session/session"
import type { SavingsLine } from "./savingsLine"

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
