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

type OfferPage = Pick<Page, "now" | "seconds"> & { loaders: { fasterOffer?: unknown } }

export function useFasterWithdrawal(
  {
    fasterOffer,
    page,
    wallet,
  }: Pick<Session, "fasterOffer" | "page" | "wallet"> & { page: OfferPage },
  {
    active,
    answerWithinMs,
  }: {
    active: boolean
    answerWithinMs?: number
  },
): FasterWithdrawalState {
  const built = useStore(wallet, serviceStatus) === "ready"
  const on = active && (!!page.loaders.fasterOffer || built)
  const [openedAt, setOpenedAt] = useState<number>()
  if (on !== (openedAt !== undefined)) setOpenedAt(on ? page.now() : undefined)
  const state = useStore(on ? fasterOffer : UNREAD)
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
