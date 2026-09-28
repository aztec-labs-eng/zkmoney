/**
 * Recipient-side claim window on `/link`. `from_claimable` is not in the URL — it lives in the
 * escrow note (and on this device's create row). Compare against chain-tip seconds, never the wall
 * clock: the sandbox ticker and `Date.now()` routinely diverge.
 */

import { useEffect, useRef, useState } from "react"
import type { AztecNode } from "@aztec/aztec.js/node"
import { PAYLINK_CANCEL_MARGIN_SECONDS } from "@obsidion/core/constants"
import { isPaylinkWindowNotOpenRevert, isPaylinkWindowRevert } from "@obsidion/front-core"

export const PAYLINK_NOT_CLAIMABLE_YET_MESSAGE =
  "This link isn't claimable yet. Try again in a moment."

/**
 * Seconds past `from_claimable` before the wallet offers a claim. The prompt reads the node tip, but the
 * claim proves against the block the PXE has synced to, which trails the tip; a claim taken at the
 * boundary was refused as not yet claimable.
 */
export const PAYLINK_CLAIM_MARGIN_SECONDS = 30
export const PAYLINK_WINDOW_MESSAGE =
  "The window for this action has closed. Refresh the link to see what it offers now."

/** Error-sheet copy for a claim the escrow's time gate refused; `undefined` for any other error. */
export function claimWindowRevertCopy(
  error: unknown,
): { title: string; message: string } | undefined {
  if (isPaylinkWindowNotOpenRevert(error))
    return { title: "Not claimable yet", message: PAYLINK_NOT_CLAIMABLE_YET_MESSAGE }
  // Expired at the window's end: waiting won't reopen it.
  if (isPaylinkWindowRevert(error))
    return { title: "Window closed", message: PAYLINK_WINDOW_MESSAGE }
}

/**
 * Seconds until a claim can be offered: 0 once the window plus the proving margin is open, and
 * `undefined` while either timestamp is unknown. Unknown is not open — a claim taken then is refused
 * by the chain.
 */
export function claimWaitSeconds(
  claimableFrom: number | undefined,
  chainNow: number | undefined,
): number | undefined {
  if (claimableFrom == null || chainNow == null) return undefined
  return Math.max(0, claimableFrom + PAYLINK_CLAIM_MARGIN_SECONDS - chainNow)
}

/**
 * True while a creator's cancel can still land before `refundable_until`. The refund tx expires
 * there, and proof + inclusion must finish first, so the offer closes a margin early.
 */
export function canCancelAt(refundableUntil: number, chainNow: number): boolean {
  return chainNow + Number(PAYLINK_CANCEL_MARGIN_SECONDS) < refundableUntil
}

/** Remaining seconds as `m:ss`, or `h:mm:ss` once an hour has elapsed. */
export function formatClaimCountdown(remainingSec: number): string {
  const sec = Math.max(0, Math.floor(remainingSec))
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
  return `${m}:${String(s).padStart(2, "0")}`
}

/** Slot boundaries are `genesis + k * slotDuration`, in Unix seconds on a live network. */
interface SlotGrid {
  genesis: number
  slotDuration: number
}

/**
 * Device-clock seconds until the block that opens a claim at chain time `target` lands. A block
 * carries its slot's start time and lands `lead` seconds before it, so the window opens with the
 * first slot at or after `target`.
 */
export function secondsToOpeningBlock(target: number, now: number, grid: SlotGrid, lead: number) {
  const slot = Math.ceil((target - grid.genesis) / grid.slotDuration)
  return Math.ceil(grid.genesis + slot * grid.slotDuration - lead - now)
}

/**
 * The countdown for a positive `claimWait`. Chain time moves a whole slot at a time, so the label
 * runs on the device clock toward the block that opens the window. Where chain time is not device
 * time (the sandbox warps it) the label steps with each block instead. The claim itself stays gated
 * on chain time.
 */
export function useClaimCountdown(
  claimWait: number | undefined,
  chainNow: number | undefined,
  node: AztecNode | undefined,
): string | undefined {
  const [grid, setGrid] = useState<SlotGrid>()
  useEffect(() => {
    if (!node) return
    let live = true
    Promise.resolve()
      .then(() => node.getL1Constants())
      .then(
        (c) => live && setGrid({ genesis: Number(c.l1GenesisTime), slotDuration: c.slotDuration }),
        () => {}, // No grid: the label steps with each block.
      )
    return () => {
      live = false
    }
  }, [node])

  // How far ahead of the device clock a block's timestamp is when it lands. Measured on a block seen
  // arriving, never on the first read, which may be of a block that landed a slot ago; the label
  // says "about" until then.
  const [lead, setLead] = useState<number>()
  const firstRead = useRef<number>(undefined)
  useEffect(() => {
    if (chainNow === undefined) return
    if (firstRead.current === undefined) firstRead.current = chainNow
    else if (chainNow !== firstRead.current) setLead(chainNow - Date.now() / 1000)
  }, [chainNow])

  const [now, setNow] = useState<number>()
  useEffect(() => {
    if (!claimWait) return
    const read = () => setNow(Date.now() / 1000)
    read()
    const timer = setInterval(read, 1000)
    return () => clearInterval(timer)
  }, [claimWait])

  if (!claimWait || chainNow === undefined) return undefined
  const onGrid = now !== undefined && grid && Math.abs(chainNow - now) < 2 * grid.slotDuration
  const left = onGrid
    ? secondsToOpeningBlock(chainNow + claimWait, now, grid, lead ?? 0)
    : claimWait
  if (left <= 0) return "Ready to claim any moment now"
  const about = onGrid && lead === undefined ? "about " : ""
  return `Ready to claim in ${about}${formatClaimCountdown(left)}`
}
