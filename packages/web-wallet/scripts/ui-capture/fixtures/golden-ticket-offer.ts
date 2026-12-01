import * as actual from "../../../../front-core/src/engine/paylinks/ticketOffer"
import { fixtureState } from "./control"
export * from "../../../../front-core/src/engine/paylinks/ticketOffer"

/** The page's golden ticket offer: no capture account service answers, so a fixture offers none. */
export const pageTicketOffer: typeof actual.pageTicketOffer = (query, accountServiceUrl) =>
  fixtureState()
    ? query<[], actual.GoldenTicketOffer | null>("goldenTicketOffer", {
        load: async () => null,
        stale: 0,
      })()
    : actual.pageTicketOffer(query, accountServiceUrl)
