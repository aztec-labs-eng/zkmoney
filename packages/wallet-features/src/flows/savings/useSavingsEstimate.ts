import {
  memoryStore,
  savingsTicking,
  selectSavingsEstimate,
  type SavingsEstimate,
  type SavingsLine,
} from "@obsidion/front-core/headless"
import { useSession, useStore } from "@obsidion/front-core/react"
import { useState } from "react"

/**
 * Savings' figures as the screen shows them, on the page's estimate clock: they tick every
 * `SAVINGS_ESTIMATE_TICK_MS` while they move and the page shows.
 */
export function useSavingsEstimate(savings: SavingsLine, enabled: boolean): SavingsEstimate {
  const { page } = useSession()
  const [still] = useState(() => memoryStore(0).readonly)
  const now = useStore(savingsTicking(savings, enabled) ? page.savingsEstimateClock : still)
  return selectSavingsEstimate(savings, enabled, now)
}
