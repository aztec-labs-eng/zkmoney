/**
 * Recipient-side claim window on `/link`. `from_claimable` is not in the URL — it lives in the
 * escrow note (and on this device's create row). Compare against chain-tip seconds, never the wall
 * clock: the sandbox ticker and `Date.now()` routinely diverge.
 */

import { useEffect, useReducer, useState } from "react"
import { PAYLINK_CANCEL_MARGIN_SECONDS } from "@obsidion/core/constants"

export const PAYLINK_NOT_CLAIMABLE_YET_MESSAGE = "This link isn't claimable yet. Try again in a moment."

/**
 * Seconds past `from_claimable` before the wallet offers a claim. The prompt reads the node tip, but the
 * claim proves against the block the PXE has synced to, which trails the tip; a claim taken at the
 * boundary was refused as not yet claimable.
 */
export const PAYLINK_CLAIM_MARGIN_SECONDS = 30
export const PAYLINK_WINDOW_MESSAGE =
  "The window for this action has closed. Refresh the link to see what it offers now."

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

/**
 * The countdown for a positive `claimWait`. Chain time moves only per block, so between blocks the
 * label runs on elapsed wall time, then holds until a block actually opens the window: the claim
 * itself stays gated on chain time.
 */
export function useClaimCountdown(claimWait: number | undefined): string | undefined {
  // Restart the wall clock whenever a block moves `claimWait`.
  const [since, setSince] = useState({ wait: claimWait, at: Date.now() })
  if (since.wait !== claimWait) setSince({ wait: claimWait, at: Date.now() })
  const [, tick] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    if (!claimWait) return
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [claimWait])
  if (!claimWait) return undefined
  const left = claimWait - Math.floor((Date.now() - since.at) / 1000)
  return left > 0
    ? `Ready to claim in ${formatClaimCountdown(left)}`
    : "Ready to claim any moment now"
}
