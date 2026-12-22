import { useState } from "react"
import {
  memoryStore,
  sipaReasonShown,
  type SipaCapacityKey,
  type SipaProcessingState,
  type Page,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

export function useSipaProcessing(
  {
    page,
    sipaDeposits,
    sipaProcessingObserver: observer,
  }: Pick<Session, "sipaDeposits" | "sipaProcessingObserver"> & { page: Pick<Page, "wallClock"> },
  sipaAddress: string | undefined,
): {
  state?: SipaProcessingState
  shown?: SipaProcessingState
  capacityKey?: SipaCapacityKey
} {
  const [nothingWaits] = useState(
    () => memoryStore<ReadonlyMap<string, SipaProcessingState>>(new Map()).readonly,
  )
  useStore(observer?.states ?? nothingWaits)
  const id = sipaAddress?.toLowerCase()
  const record = useStore(sipaDeposits.view, ({ records }) =>
    records.find((r) => r.sipaAddress.toLowerCase() === id),
  )
  const { wallClock } = page
  const now = useStore(wallClock)
  const state = sipaAddress ? observer?.stateFor(sipaAddress) : undefined
  const shown = sipaReasonShown(state, record ?? { phase: "funded", startTime: now }, now)
  const capacityKey = sipaAddress ? observer?.capacityKeyFor(sipaAddress) : undefined
  return { state, shown: shown ? state : undefined, capacityKey }
}
