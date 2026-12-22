import { useState } from "react"
import {
  chainLead,
  memoryStore,
  type ArrivalGrid,
  type ChainClock,
  type ChainTime,
  type Page,
  type QueryEntry,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { countdownClock, selectClaimCountdown } from "../../paylink/claimWindow"

type CountdownPage = Pick<Page, "seconds"> & {
  slotGrid: QueryEntry<ArrivalGrid>
  chainClock: ChainClock
}

const stillClocks = () => ({
  device: memoryStore(0).readonly,
  chain: memoryStore<ChainTime | undefined>(undefined).readonly,
})

export function useClaimCountdown(
  session: Pick<Session, "page"> & { page: CountdownPage },
  claimWait: number | undefined,
  chainNow: number | undefined,
): string | undefined {
  const { page } = session
  const [still] = useState(stillClocks)
  const arrival = useStore(page.slotGrid)
  const lead = useStore(claimWait ? page.chainClock : still.chain, chainLead)
  const now = useStore(countdownClock(claimWait, page.seconds, still.device)) / 1000
  return selectClaimCountdown(claimWait, chainNow, now, arrival, lead)
}
