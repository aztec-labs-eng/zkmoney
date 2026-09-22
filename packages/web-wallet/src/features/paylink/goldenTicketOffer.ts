import { useEffect, useState } from "react"
import { AccountServiceClient } from "@obsidion/front-core"
import { getConfig } from "../../config/env"

/** What the claim server offers a paylink signup: the threshold and the reduced schedule it buys. */
export interface GoldenTicketOffer {
  threshold: string
  schedule: { fee: string; minDeposit: string }
}

/**
 * Null when the network issues no tickets (none configured, or paused), or the server predates the
 * schedule in `/domain/info`: without the schedule the wallet cannot price the slice before
 * spending a ticket, so the link is claimed on Home after an ordinary signup instead.
 */
export async function fetchGoldenTicketOffer(): Promise<GoldenTicketOffer | null> {
  const info = await new AccountServiceClient(getConfig().accountServiceUrl).domainInfo()
  const ticket = info.goldenTicket
  if (!ticket?.schedule) return null
  return { threshold: ticket.threshold, schedule: ticket.schedule }
}

/** Undefined while the read is in flight; a failed read reads as no offer. */
export function useGoldenTicketOffer(): GoldenTicketOffer | null | undefined {
  const [offer, setOffer] = useState<GoldenTicketOffer | null>()
  useEffect(() => {
    let live = true
    fetchGoldenTicketOffer()
      .catch(() => null)
      .then((result) => {
        if (live) setOffer(result)
      })
    return () => {
      live = false
    }
  }, [])
  return offer
}
