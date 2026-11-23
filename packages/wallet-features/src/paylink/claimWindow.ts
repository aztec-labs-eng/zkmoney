/**
 * Recipient-side claim window on `/link`. `from_claimable` is not in the URL — it lives in the
 * escrow note (and on this device's create row). Compare against chain-tip seconds, never the wall
 * clock: the sandbox ticker and `Date.now()` routinely diverge.
 */
import copy from "./claimWindow.copy"
import type { LinkStatus, PaymentLink } from "./types"

/**
 * Seconds past `from_claimable` before the wallet offers a claim. The prompt reads the node tip, but the
 * claim proves against the block the PXE has synced to, which trails the tip; a claim taken at the
 * boundary was refused as not yet claimable.
 */
export const PAYLINK_CLAIM_MARGIN_SECONDS = 30

/** The link at `chainNow`, by the contract's `is_past`. An unknown tip or window reads as open;
 *  the contract still refuses a late claim. */
export function withExpiry(link: PaymentLink, chainNow: number | undefined): PaymentLink {
  const past = link.claimableUntil != null && chainNow != null && chainNow > link.claimableUntil
  return link.status === "unclaimed" && past ? { ...link, status: "expired" } : link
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
export interface SlotGrid {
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

/** One-line form of the closed-link copy for sheets over an open claim. */
export function closedLinkMessage(status: LinkStatus): string | undefined {
  if (status === "unclaimed") return undefined
  const { title, caption } = copy.closed[status]
  return `${title}. ${caption}`
}
