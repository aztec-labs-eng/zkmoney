import type { GoldenTicketOffer, QueryState } from "@obsidion/front-core/headless"

export const shownOffer = (s: QueryState<GoldenTicketOffer | null>) =>
  s.status === "ready" && !s.refreshing && s.error === undefined ? s.value : undefined

export const offerFailed = (s: QueryState<GoldenTicketOffer | null>) =>
  s.status === "failed" || s.error !== undefined
