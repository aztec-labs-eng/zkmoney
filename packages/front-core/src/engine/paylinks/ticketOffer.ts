import { isBaseUnits } from "@obsidion/core/constants"
import { AccountServiceClient } from "../../oxide/accountServiceClient"
import { WalletError } from "../errors"
import type { QueryEntry, QueryFactory } from "../runtime/query"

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
async function fetchGoldenTicketOffer(
  accountServiceUrl: string,
): Promise<GoldenTicketOffer | null> {
  const info = await new AccountServiceClient(accountServiceUrl, {
    readOnly: true,
  }).domainInfo()
  const ticket = info.goldenTicket
  if (!ticket?.schedule) return null
  // A threshold no note can be compared against is a failed read, not an offer.
  if (!isBaseUnits(ticket.threshold))
    throw new WalletError("unknown", "invalid golden ticket threshold")
  return { threshold: ticket.threshold, schedule: ticket.schedule }
}

/** The page's offer, read again by each view that opens after the last one closed. */
export function pageTicketOffer(
  query: QueryFactory,
  accountServiceUrl: string,
): QueryEntry<GoldenTicketOffer | null> {
  return query<[], GoldenTicketOffer | null>("goldenTicketOffer", {
    load: () => fetchGoldenTicketOffer(accountServiceUrl),
    stale: 0,
  })()
}

export type PageTicketOffer = ReturnType<typeof pageTicketOffer>
