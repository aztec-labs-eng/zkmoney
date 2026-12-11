/** What the card screen shows, from a Card client summary. Pure: it reads only what is loaded. */
import type { CardSummary } from "@obsidion/front-core/headless"

export interface CardView {
  stage: "none" | "delayed" | "active" | "locked"
  last4: string | undefined
  available: bigint
  cardCredit: bigint
  pending: bigint
  /** Cancelled and replaced cards, newest first. */
  history: { id: string; status: string; last4: string | undefined }[]
}

export function selectCardView(s: CardSummary): CardView {
  const live = s.live
  const stage = !live
    ? "none"
    : !live.providerCardId
    ? "delayed"
    : live.userLocked || live.systemLocked || s.vault?.policy.locked
    ? "locked"
    : "active"
  return {
    stage,
    last4: live?.last4 ?? undefined,
    available: s.available,
    cardCredit: s.cardCredit,
    pending: s.pending,
    history: s.state.cards
      .filter((c) => c.id !== live?.id)
      .map((c) => ({ id: c.id, status: c.status, last4: c.last4 ?? undefined }))
      .reverse(),
  }
}
