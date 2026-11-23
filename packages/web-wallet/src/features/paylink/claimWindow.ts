/**
 * The claim window's web half: the countdown a view reads. The window's arithmetic and words are
 * wallet-features' `paylink/claimWindow`.
 */

import { useEffect, useRef, useState } from "react"
import { memoryStore, type Session } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import type { ReadonlyStore } from "@obsidion/front-core"
import {
  formatClaimCountdown,
  secondsToOpeningBlock,
  type SlotGrid,
} from "@obsidion/wallet-features/paylink/claimWindow"
import copy from "@obsidion/wallet-features/paylink/claimWindow.copy"
import { fmt } from "../../lib/fmt"

const NO_CLOCK = memoryStore(0).readonly

/** The clock a countdown reads: the page's `seconds` while a wait is set, a still one otherwise. */
export const countdownClock = (wait: number | undefined, seconds: ReadonlyStore<number>) =>
  wait ? seconds : NO_CLOCK

/**
 * The countdown for a positive `claimWait`. Chain time moves a whole slot at a time, so the label
 * runs on the device clock toward the block that opens the window. Where chain time is not device
 * time (the sandbox warps it) the label steps with each block instead. The claim itself stays gated
 * on chain time.
 */
export function useClaimCountdown(
  claimWait: number | undefined,
  chainNow: number | undefined,
  page: Pick<Session["page"], "slotGrid" | "seconds">,
): string | undefined {
  // Without the grid the label steps with each block.
  const arrival = useStore(page.slotGrid)
  const grid: SlotGrid | undefined =
    arrival.status === "ready"
      ? {
          genesis: arrival.value.l1GenesisTime,
          slotDuration: arrival.value.slotDuration,
        }
      : undefined

  // How far ahead of the device clock a block's timestamp is when it lands. Measured on a block seen
  // arriving, never on the first read, which may be of a block that landed a slot ago; the label
  // says "about" until then.
  const [lead, setLead] = useState<number>()
  const firstRead = useRef<number>(undefined)
  // eslint-disable-next-line local/effect-hook -- ZKM-1942
  useEffect(() => {
    if (chainNow === undefined) return
    if (firstRead.current === undefined) firstRead.current = chainNow
    else if (chainNow !== firstRead.current) setLead(chainNow - Date.now() / 1000)
  }, [chainNow])

  const now = useStore(countdownClock(claimWait, page.seconds)) / 1000

  if (!claimWait || chainNow === undefined) return undefined
  const onGrid = grid && Math.abs(chainNow - now) < 2 * grid.slotDuration
  const left = onGrid
    ? secondsToOpeningBlock(chainNow + claimWait, now, grid, lead ?? 0)
    : claimWait
  if (left <= 0) return copy.readyAnyMoment
  const countdown = formatClaimCountdown(left)
  return onGrid && lead === undefined
    ? fmt(copy.readyInAbout, { countdown })
    : fmt(copy.readyIn, { countdown })
}
