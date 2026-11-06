import { useCallback, useEffect, useState } from "react"
import { useResource } from "@obsidion/front-core"
import { useSession } from "../../session/session"
import type { GoldenTicketOffer, PageTicketOffer } from "./ticketOffer"

/** The offer read as a page sees it. `offer` is undefined while the read is in flight or failed. */
export interface GoldenTicketOfferRead {
  offer: GoldenTicketOffer | null | undefined
  /** The read failed, so nothing is confirmed either way: no signup mode can be chosen on it. */
  failed: boolean
  retry: () => void
}

/** Starts the read before the page that shows it mounts; that page's first read takes it. */
export const prefetchGoldenTicketOffer = (offers: PageTicketOffer): void => offers.early.demand()

/** The prefetched offer once it has landed. */
export const usePrefetchedGoldenTicketOffer = (offers: PageTicketOffer) => useResource(offers.early)

/** The session page's offer. */
export function useGoldenTicketOffer(): GoldenTicketOfferRead {
  const offers = useSession().page.ticketOffer
  // A prefetch that already landed shows from the first frame, for the read that takes it.
  const [offer, setOffer] = useState<GoldenTicketOffer | null | undefined>(offers.landed)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    let live = true
    const early = attempt === 0 ? offers.take() : undefined
    if (!early) {
      setOffer(undefined)
      setFailed(false)
    }
    ;(early ?? offers.fetch()).then(
      (result) => {
        if (live) setOffer(result)
      },
      () => {
        if (live) setFailed(true)
      },
    )
    return () => {
      live = false
    }
  }, [attempt, offers])
  const retry = useCallback(() => setAttempt((n) => n + 1), [])
  return { offer, failed, retry }
}
