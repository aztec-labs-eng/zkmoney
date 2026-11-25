/**
 * The claim window's countdown a view reads. The window's arithmetic and words are
 * `paylink/claimWindow`.
 */

import { useEffect, useRef, useState } from "react"
import {
  memoryStore,
  type ArrivalGrid,
  type Page,
  type QueryEntry,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { countdownClock, selectClaimCountdown } from "../../paylink/claimWindow"

/** What the countdown reads of the front's page: the rollup's slot grid and the page's clocks. */
type CountdownPage = Pick<Page, "now" | "seconds"> & { slotGrid: QueryEntry<ArrivalGrid> }

/** The clock a countdown with no wait reads, built per mount. */
const stillClock = () => memoryStore(0).readonly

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
  const [still] = useState(stillClock)
  // Without the grid the label steps with each block.
  const arrival = useStore(page.slotGrid)

  // How far ahead of the device clock a block's timestamp is when it lands. Measured on a block seen
  // arriving, never on the first read, which may be of a block that landed a slot ago; the label
  // says "about" until then.
  const [lead, setLead] = useState<number>()
  const firstRead = useRef<number>(undefined)
  // eslint-disable-next-line local/effect-hook -- ZKM-1942
  useEffect(() => {
    if (chainNow === undefined) return
    if (firstRead.current === undefined) firstRead.current = chainNow
    else if (chainNow !== firstRead.current) setLead(chainNow - page.now() / 1000)
  }, [chainNow, page])

  const now = useStore(countdownClock(claimWait, page.seconds, still)) / 1000
  return selectClaimCountdown(claimWait, chainNow, now, arrival, lead)
}
