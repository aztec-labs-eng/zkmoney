import {
  memoryStore,
  savingsTicking,
  selectSavingsEstimate,
  type SavingsEstimate,
  type SavingsLine,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useState } from "react"

export function useSavingsEstimate(
  { page }: Pick<Session, "page">,
  savings: SavingsLine,
  enabled: boolean,
): SavingsEstimate {
  const [still] = useState(() => memoryStore(0).readonly)
  const now = useStore(savingsTicking(savings, enabled) ? page.savingsEstimateClock : still)
  return selectSavingsEstimate(savings, enabled, now)
}
