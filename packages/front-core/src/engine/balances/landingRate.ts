import { holdingCatalog } from "@obsidion/core/oxide"
import type { ChainReads } from "../../oxide/chainReads"
import { deadline } from "../../utils/withTimeout"
import { bestEffort, WalletError } from "../errors"
import type { QueryEntry, QueryFactory } from "../runtime/query"
import type { CorePage } from "../session/session"
import { highestRate } from "./savingsLine"

/** How long the landing waits on the live rates before it shows with those it has. */
const LANDING_RATE_WAIT_MS = 2_000

/** The highest yearly rate Savings offers, at `RATE_SCALE`; undefined when none is read. */
export type LiveRate = { rate: bigint | undefined }
export type LandingRate = QueryEntry<LiveRate>

/** What the landing's rate reads of its page. */
export interface LandingRateFacts {
  config: Pick<CorePage["config"], "holdings">
  chain: Pick<ChainReads, "holdings" | "holdingPrice">
}

/**
 * The highest live rate among the holdings the profile lists, with no account: what the landing
 * advertises. Read once per page, started by the boot as soon as the config is up. Each holding's
 * rate is read on its own within one wait, so a read that fails or is still out when the wait ends
 * leaves the others' rates; with none read, it settles without a rate.
 */
export const landingRate = (
  query: QueryFactory,
  { config, chain }: LandingRateFacts,
): LandingRate =>
  query<[], LiveRate>("landingRate", {
    load: async () => {
      // eslint-disable-next-line local/timer-in-view -- ZKM-2312
      const wait = deadline(
        LANDING_RATE_WAIT_MS,
        () => new WalletError("timeout", `timed out after ${LANDING_RATE_WAIT_MS}ms`),
      )
      const read = <T>(work: Promise<T>) => bestEffort("holding.rateUnread", wait.within(work))
      try {
        const deployment = await read(chain.holdings.read())
        const listed = deployment ? holdingCatalog(deployment, config.holdings).holdings : []
        const prices = await Promise.all(listed.map((h) => read(chain.holdingPrice(h).read())))
        return { rate: highestRate(prices.map((price) => price?.rate)) }
      } finally {
        wait.clear()
      }
    },
  })()
