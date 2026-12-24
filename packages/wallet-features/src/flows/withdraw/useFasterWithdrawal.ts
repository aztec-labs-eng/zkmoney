import { useState } from "react"
import {
  allowanceCovers,
  serviceStatus,
  UNREAD,
  shownOffer,
  type FasterOffer,
  type FasterWithdrawal,
  type FasterWithdrawalState,
  type Page,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useSponsoredAllowance } from "../allowance/useSponsoredAllowance"

/** What the hook reads of the front's page: its clocks, and whether a demo stands in for the quote. */
type OfferPage = Pick<Page, "now" | "seconds"> & { loaders: { fasterOffer?: unknown } }

/**
 * The faster option while `active` and the wallet's node is up; none while loading, at a zero tip,
 * or while the session's allowance does not cover its `charge`. It loads until a quote answers or
 * gives up, or until `answerWithinMs` after the view opened.
 */
export function useFasterWithdrawal(
  {
    fasterOffer,
    page,
    wallet,
    sponsoredAllowance,
  }: Pick<Session, "fasterOffer" | "page" | "wallet" | "sponsoredAllowance"> & { page: OfferPage },
  {
    active,
    charge,
    answerWithinMs,
  }: {
    active: boolean
    /**
     * What the flow charges the allowance on Faster. Undefined while that is unknown, which refuses
     * nothing, as an allowance not read yet does.
     */
    charge: (offer: FasterWithdrawal) => bigint | undefined
    /** A shorter wait of the view's own for its first quote. */
    answerWithinMs?: number
  },
): FasterWithdrawalState {
  const built = useStore(wallet, serviceStatus) === "ready"
  // A demo page's stand-in reads no node, so it needs no wallet.
  const on = active && (!!page.loaders.fasterOffer || built)
  const [openedAt, setOpenedAt] = useState<number>()
  if (on !== (openedAt !== undefined)) setOpenedAt(on ? page.now() : undefined)
  const state = useStore(on ? fasterOffer : UNREAD)
  const { snapshot } = useSponsoredAllowance({ sponsoredAllowance }, on)
  const now = useStore(page.seconds)
  if (!on || openedAt === undefined) return { current: false, loading: false }
  const pays = (offer: FasterWithdrawal) => {
    const cost = charge(offer)
    return (
      cost === undefined || snapshot.status !== "ready" || allowanceCovers(snapshot.state, cost)
    )
  }
  return shownOffer(
    state,
    now,
    answerWithinMs === undefined ? undefined : openedAt + answerWithinMs,
    pays,
  )
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    fasterOffer: FasterOffer
  }
}
