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

export function useDepositArrivalMinutes({
  page,
}: {
  page: Pick<Page, "wallClock"> & { slotGrid: QueryEntry<ArrivalGrid> }
}): number | undefined {
  const [noClock] = useState(() => memoryStore(0).readonly)
  const read = useStore(page.slotGrid)
  const grid = read.status === "ready" ? read.value : undefined
  const { wallClock } = page
  const nowSeconds = Math.floor(useStore(grid ? wallClock : noClock) / 1000)
  return grid && depositArrivalMinutes(depositArrivalSeconds({ nowSeconds, ...grid }))
}
