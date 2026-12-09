/**
 * The claim window's countdown a view reads. The window's arithmetic and words are
 * `paylink/claimWindow`.
 */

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

/** What the countdown reads of the front's page: the rollup's slot grid and the page's clocks. */
type CountdownPage = Pick<Page, "seconds"> & {
  slotGrid: QueryEntry<ArrivalGrid>
  chainClock: ChainClock
}

/** The clocks a countdown with no wait reads, built per mount. */
const stillClocks = () => ({
  device: memoryStore(0).readonly,
  chain: memoryStore<ChainTime | undefined>(undefined).readonly,
})

/**
 * The countdown for a positive `claimWait`. Chain time moves a whole slot at a time, so the label
 * runs on the device clock toward the block that opens the window. Where chain time is not device
 * time (the sandbox warps it) the label steps with each block instead. The claim itself stays gated
 * on chain time.
 */
export function useClaimCountdown(
  session: Pick<Session, "page"> & { page: CountdownPage },
  claimWait: number | undefined,
  chainNow: number | undefined,
): string | undefined {
  const { page } = session
  const [still] = useState(stillClocks)
  // Without the grid the label steps with each block.
  const arrival = useStore(page.slotGrid)
  // How far ahead of the device clock a block's timestamp is when it lands, which the chain clock
  // measures once it sees a block land; the label says "about" until then.
  const lead = useStore(claimWait ? page.chainClock : still.chain, chainLead)
  const now = useStore(countdownClock(claimWait, page.seconds, still.device)) / 1000
  return selectClaimCountdown(claimWait, chainNow, now, arrival, lead)
}
