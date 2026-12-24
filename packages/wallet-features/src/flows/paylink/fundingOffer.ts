/** The faster option of the burn that funds a registration, which a link's voucher pays. */
import {
  fasterOffers,
  loadFasterWithdrawal,
  type FasterOffer,
  type Page,
  type Service,
  type Session,
  type WithdrawalSpeedupEstimator,
} from "@obsidion/front-core/headless"
import { fundingLatencyCap } from "./sponsoredPaylink"

/** What the offer reads of its session: the quote's reads, and the page's sponsors for the rail. */
type FundingOfferSession = Pick<
  Session,
  "fasterOffer" | "wallet" | "contractService" | "burnDurations"
> & {
  page: Pick<Page, "query" | "now" | "config" | "chain" | "sponsors"> & {
    speedupEstimator: Service<WithdrawalSpeedupEstimator>
    loaders?: { fasterOffer?: unknown }
  }
}

/**
 * A funding burn's faster option, quoted against the latency cap of the rail that pays it. A demo
 * page's stand-in quote is the session's own.
 */
export function fundingOffers(session: FundingOfferSession): FasterOffer {
  const { page } = session
  if (page.loaders?.fasterOffer) return session.fasterOffer
  return fasterOffers(
    page.query,
    {
      speedupEstimator: page.speedupEstimator,
      wallet: session.wallet,
      contractService: session.contractService,
    },
    (_signal, { speedupEstimator, wallet, contractService }) =>
      loadFasterWithdrawal(session.burnDurations, page, {
        estimator: speedupEstimator,
        wallet,
        maxLatencyTip: () => fundingLatencyCap({ wallet, contractService, session }),
      }),
    page.now,
  )
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    fundingOffer: FasterOffer
  }
}
