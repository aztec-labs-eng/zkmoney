import type { ArrivalGrid, QueryState, ReadonlyStore } from "@obsidion/front-core/headless"
import { fmt } from "../fmt"
import copy from "./claimWindow.copy"
import type { LinkStatus, PaymentLink } from "./types"

export const PAYLINK_CLAIM_MARGIN_SECONDS = 30

export function withExpiry(link: PaymentLink, chainNow: number | undefined): PaymentLink {
  const past = link.claimableUntil != null && chainNow != null && chainNow > link.claimableUntil
  return link.status === "unclaimed" && past ? { ...link, status: "expired" } : link
}

export function claimWaitSeconds(
  claimableFrom: number | undefined,
  chainNow: number | undefined,
): number | undefined {
  if (claimableFrom == null || chainNow == null) return undefined
  return Math.max(0, claimableFrom + PAYLINK_CLAIM_MARGIN_SECONDS - chainNow)
}

export function formatClaimCountdown(remainingSec: number): string {
  const sec = Math.max(0, Math.floor(remainingSec))
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
  return `${m}:${String(s).padStart(2, "0")}`
}

export interface SlotGrid {
  genesis: number
  slotDuration: number
}

export function secondsToOpeningBlock(target: number, now: number, grid: SlotGrid, lead: number) {
  const slot = Math.ceil((target - grid.genesis) / grid.slotDuration)
  return Math.ceil(grid.genesis + slot * grid.slotDuration - lead - now)
}

export function closedLinkMessage(status: LinkStatus): string | undefined {
  if (status === "unclaimed") return undefined
  const { title, caption } = copy.closed[status]
  return `${title}. ${caption}`
}

export const countdownClock = (
  wait: number | undefined,
  seconds: ReadonlyStore<number>,
  still: ReadonlyStore<number>,
) => (wait ? seconds : still)

export function selectClaimCountdown(
  claimWait: number | undefined,
  chainNow: number | undefined,
  now: number,
  arrival: QueryState<ArrivalGrid>,
  lead: number | undefined,
): string | undefined {
  if (!claimWait || chainNow === undefined) return undefined
  const grid: SlotGrid | undefined =
    arrival.status === "ready"
      ? { genesis: arrival.value.l1GenesisTime, slotDuration: arrival.value.slotDuration }
      : undefined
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
