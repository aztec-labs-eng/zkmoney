import { useStore } from "@obsidion/front-core/react"
import type { GoldenTicketOffer, PageTicketOffer, Session } from "@obsidion/front-core/headless"
import { offerFailed, shownOffer } from "../../paylink/ticketOffer"

export interface GoldenTicketOfferRead {
  offer: GoldenTicketOffer | null | undefined
  failed: boolean
  retry: () => void
}

export function useGoldenTicketOffer(
  session: Pick<Session, "page"> & { page: { ticketOffer: PageTicketOffer } },
): GoldenTicketOfferRead {
  const entry = session.page.ticketOffer
  const offer = useStore(entry, shownOffer)
  const failed = useStore(entry, offerFailed)
  return { offer, failed, retry: entry.refresh }
}
