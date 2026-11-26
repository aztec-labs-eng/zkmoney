import { useState } from "react"
import {
  depositArrivalMinutes,
  depositArrivalSeconds,
  memoryStore,
  type ArrivalGrid,
  type Page,
  type QueryEntry,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

/**
 * Minutes until a deposit spotted now would credit the balance, from the rollup's slot grid.
 * Unknown while the read is out or once it failed.
 */
export function useDepositArrivalMinutes({
  page,
}: {
  page: Pick<Page, "wallClock"> & { slotGrid: QueryEntry<ArrivalGrid> }
}): number | undefined {
  // A clock that never ticks, read while nothing waits on the time.
  const [noClock] = useState(() => memoryStore(0).readonly)
  const read = useStore(page.slotGrid)
  const grid = read.status === "ready" ? read.value : undefined
  // The clock ticks only once the grid is read.
  const { wallClock } = page
  const nowSeconds = Math.floor(useStore(grid ? wallClock : noClock) / 1000)
  return grid && depositArrivalMinutes(depositArrivalSeconds({ nowSeconds, ...grid }))
}
