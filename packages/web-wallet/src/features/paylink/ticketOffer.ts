import {
  AccountServiceClient,
  ON_DEMAND,
  resource,
  WalletError,
  type ReadonlyStore,
  type ResourceState,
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

const UNREAD: ResourceState<never> = { status: "pending" }

/**
 * The page's offer reads. The pre-boot visitor page demands `early`. `offer` is what a page shows:
 * its first reader takes `early`, and each later reader the page gets after it had none reads the
 * offer again from scratch, never from an earlier read.
 */
export function pageTicketOffer(config: WebWalletConfig) {
  const early = resource("goldenTicketOffer", ON_DEMAND, () => fetchGoldenTicketOffer(config))
  let readers = 0
  let taken = false
  const offer: ReadonlyStore<ResourceState<GoldenTicketOffer | null>> = {
    get: () => (readers === 0 && taken ? UNREAD : early.get()),
    subscribe(listener) {
      const off = early.subscribe(listener)
      if (readers++ === 0) {
        // A failed prefetch shows as failed, not read again.
        if (taken) early.retry()
        else if (early.get().status !== "failed") early.demand()
        taken = true
      }
      // Counted down after the current task, so a reader that resubscribes keeps its read.
      return () => {
        off()
        queueMicrotask(() => readers--)
      }
    },
  }
  return { early, offer, retry: () => early.retry() }
}

export type PageTicketOffer = ReturnType<typeof pageTicketOffer>
