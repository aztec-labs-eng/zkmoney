import type { GoldenTicketOffer, QueryState } from "@obsidion/front-core/headless"

/**
 * The offer a view shows: none while it is read again or after a failed re-read, so a stale read
 * never wins.
 */
export const shownOffer = (s: QueryState<GoldenTicketOffer | null>) =>
  s.status === "ready" && !s.refreshing && s.error === undefined ? s.value : undefined

/** The last read failed, first or again: nothing is confirmed either way. */
export const offerFailed = (s: QueryState<GoldenTicketOffer | null>) =>
  s.status === "failed" || s.error !== undefined
