import { useResource, useStore } from "@obsidion/front-core"
import { useSession } from "../../session/session"
import type { GoldenTicketOffer, PageTicketOffer } from "./ticketOffer"

/** The offer read as a page sees it. `offer` is undefined while the read is in flight or failed. */
export interface GoldenTicketOfferRead {
  offer: GoldenTicketOffer | null | undefined
  /** The read failed, so nothing is confirmed either way: no signup mode can be chosen on it. */
  failed: boolean
  retry: () => void
}

/**
 * The prefetched offer once it has landed. Reading it starts the read before the page that shows it
 * mounts; that page's first read takes it.
 */
export const usePrefetchedGoldenTicketOffer = (offers: PageTicketOffer) =>
  useResource(offers.early, true)

/** The session page's offer. */
export function useGoldenTicketOffer(): GoldenTicketOfferRead {
  const offers = useSession().page.ticketOffer
  const state = useStore(offers.offer)
  return {
    offer: state.status === "ready" ? state.value : undefined,
    failed: state.status === "failed",
    retry: offers.retry,
  }
}
