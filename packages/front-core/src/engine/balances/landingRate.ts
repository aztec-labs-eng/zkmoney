import { holdingCatalog } from "@obsidion/core/oxide"
import { highestRate } from "@obsidion/core/savingsRate"
import type { ChainReads } from "../../oxide/chainReads"
import { bestEffort } from "../errors"
import type { QueryEntry, QueryFactory } from "../runtime/query"
import { within } from "../runtime/runtime"
import type { CorePage } from "../session/session"

const LANDING_RATE_WAIT_MS = 2_000

export type LiveRate = { rate: bigint | undefined }
export type LandingRate = QueryEntry<LiveRate>

export interface LandingRateFacts {
  config: Pick<CorePage["config"], "holdings">
  chain: Pick<ChainReads, "holdings" | "holdingPrice">
}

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
