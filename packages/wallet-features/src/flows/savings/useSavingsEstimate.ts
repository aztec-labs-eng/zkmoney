import {
  memoryStore,
  savingsTicking,
  selectSavingsEstimate,
  type SavingsEstimate,
  type SavingsLine,
} from "@obsidion/front-core/headless"
import { useSession, useStore } from "@obsidion/front-core/react"

const STILL = memoryStore(0).readonly

/**
 * Savings' figures as the screen shows them, on the page's estimate clock: they tick every
 * `SAVINGS_ESTIMATE_TICK_MS` while they move and the page shows.
 */
export function useSavingsEstimate(savings: SavingsLine, enabled: boolean): SavingsEstimate {
  const { page } = useSession()
  const now = useStore(savingsTicking(savings, enabled) ? page.savingsEstimateClock : STILL)
  return selectSavingsEstimate(savings, enabled, now)
}
