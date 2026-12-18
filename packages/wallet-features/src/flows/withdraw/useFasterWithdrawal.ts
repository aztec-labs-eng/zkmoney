import { useState } from "react"
import {
  serviceStatus,
  UNREAD,
  shownOffer,
  type FasterOffer,
  type FasterWithdrawalState,
  type Page,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

/** What the hook reads of the front's page: its clocks, and whether a demo stands in for the quote. */
type OfferPage = Pick<Page, "now" | "seconds"> & { loaders: { fasterOffer?: unknown } }

/**
 * The faster option of `offers`, the session's own by default, while `active` and the wallet's node
 * is up; none while loading or at a zero tip.
 * It loads until a quote answers or gives up, or until `answerWithinMs` after the view opened.
 */
export function useFasterWithdrawal(
  {
    fasterOffer,
    page,
    wallet,
  }: Pick<Session, "fasterOffer" | "page" | "wallet"> & { page: OfferPage },
  {
    active,
    answerWithinMs,
    offers,
  }: {
    active: boolean
    /** A shorter wait of the view's own for its first quote. */
    answerWithinMs?: number
    /** Another bridge's offer, such as wrapped ether's, in place of the session's own. */
    offers?: FasterOffer
  },
): FasterWithdrawalState {
  const built = useStore(wallet, serviceStatus) === "ready"
  // A demo page's stand-in reads no node, so it needs no wallet.
  const on = active && (!!page.loaders.fasterOffer || built)
  const [openedAt, setOpenedAt] = useState<number>()
  if (on !== (openedAt !== undefined)) setOpenedAt(on ? page.now() : undefined)
  const state = useStore(on ? offers ?? fasterOffer : UNREAD)
  const now = useStore(page.seconds)
  if (!on || openedAt === undefined) return { current: false, loading: false }
  return shownOffer(
    state,
    now,
    answerWithinMs === undefined ? undefined : openedAt + answerWithinMs,
  )
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    fasterOffer: FasterOffer
  }
}
