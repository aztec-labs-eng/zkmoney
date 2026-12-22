import * as actual from "../../../../front-core/src/engine/paylinks/ticketOffer"
import { fixtureState } from "./control"
export * from "../../../../front-core/src/engine/paylinks/ticketOffer"

export const pageTicketOffer: typeof actual.pageTicketOffer = (query, accountServiceUrl) =>
  fixtureState()
    ? query<[], actual.GoldenTicketOffer | null>("goldenTicketOffer", {
        load: async () => null,
        stale: 0,
      })()
    : actual.pageTicketOffer(query, accountServiceUrl)
