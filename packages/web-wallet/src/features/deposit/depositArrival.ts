import { depositArrivalMinutes, depositArrivalSeconds, memoryStore } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"

/** A clock that never ticks, read where nothing waits on the time. */
export const NO_CLOCK = memoryStore(0).readonly

/**
 * Minutes until a deposit spotted now would credit the balance, from the rollup's slot grid.
 * Unknown while the read is out or once it failed.
 */
export function useDepositArrivalMinutes(): number | undefined {
  const { page } = useSession()
  const read = useStore(page.slotGrid)
  const grid = read.status === "ready" ? read.value : undefined
  // The clock ticks only once the grid is read.
  const { wallClock } = page
  const nowSeconds = Math.floor(useStore(grid ? wallClock : NO_CLOCK) / 1000)
  return grid && depositArrivalMinutes(depositArrivalSeconds({ nowSeconds, ...grid }))
}
