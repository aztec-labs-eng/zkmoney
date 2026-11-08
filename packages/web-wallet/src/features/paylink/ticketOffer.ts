import {
  AccountServiceClient,
  ON_START,
  readyValue,
  resource,
  valueOf,
  WalletError,
} from "@obsidion/front-core"
import type { WebWalletConfig } from "../../config/env"
import { isBaseUnits } from "./ticketThreshold"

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
async function fetchGoldenTicketOffer(config: WebWalletConfig): Promise<GoldenTicketOffer | null> {
  const info = await new AccountServiceClient(config.accountServiceUrl, {
    readOnly: true,
  }).domainInfo()
  const ticket = info.goldenTicket
  if (!ticket?.schedule) return null
  // A threshold no note can be compared against is a failed read, not an offer.
  if (!isBaseUnits(ticket.threshold))
    throw new WalletError("unknown", "invalid golden ticket threshold")
  return { threshold: ticket.threshold, schedule: ticket.schedule }
}

/**
 * The page's offer reads. The pre-boot visitor page starts `early`, the page's first read takes
 * it, and every later read fetches the offer again.
 */
export function pageTicketOffer(config: WebWalletConfig) {
  // eslint-disable-next-line local/legacy-read -- ZKM-1914
  const early = resource("goldenTicketOffer", ON_START, () => fetchGoldenTicketOffer(config))
  let taken = false
  return {
    early,
    /** `early`'s offer while no read took it. */
    landed: () => (taken ? undefined : valueOf(early)),
    /** `early`'s read for the page's first read, a failed one not read again; undefined after it. */
    take: () => {
      if (taken) return undefined
      taken = true
      const state = early.get()
      // eslint-disable-next-line local/legacy-read -- ZKM-1914
      return state.status === "failed" ? Promise.reject(state.error) : readyValue(early)
    },
    fetch: () => fetchGoldenTicketOffer(config),
  }
}

export type PageTicketOffer = ReturnType<typeof pageTicketOffer>
