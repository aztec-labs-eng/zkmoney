import { holdingCatalog } from "@obsidion/core/oxide"
import { highestRate } from "@obsidion/core/savingsRate"
import type { ChainReads } from "../../oxide/chainReads"
import { bestEffort } from "../errors"
import type { QueryEntry, QueryFactory } from "../runtime/query"
import { within } from "../runtime/runtime"
import type { CorePage } from "../session/session"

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
      const rates: (bigint | undefined)[] = []
      const reads = (async () => {
        const deployment = await chain.holdings.read()
        const listed = holdingCatalog(deployment, config.holdings).holdings
        await Promise.all(
          listed.map(async (holding, i) => {
            const price = await bestEffort("holding.rateUnread", chain.holdingPrice(holding).read())
            rates[i] = price?.rate
          }),
        )
      })()
      const wait = within(reads, "landing rate", { ms: LANDING_RATE_WAIT_MS })
      await bestEffort("holding.rateUnread", wait)
      return { rate: highestRate([...rates]) }
    },
  })()
