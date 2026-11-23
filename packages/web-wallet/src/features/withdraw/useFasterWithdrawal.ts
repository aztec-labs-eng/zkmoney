import { useState } from "react"
import { serviceStatus, UNREAD } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"
import { shownOffer, type FasterWithdrawalState } from "./fasterWithdrawal"

/**
 * The faster option while `active` and the wallet's node is up; none while loading or at a zero tip.
 * It loads until a quote answers or gives up, or until `answerWithinMs` after the view opened.
 */
export function useFasterWithdrawal({
  active,
  answerWithinMs,
}: {
  active: boolean
  /** A shorter wait of the view's own for its first quote. */
  answerWithinMs?: number
}): FasterWithdrawalState {
  const { fasterOffer, page, wallet } = useSession()
  const built = useStore(wallet, serviceStatus) === "ready"
  // A demo page's stand-in reads no node, so it needs no wallet.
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
