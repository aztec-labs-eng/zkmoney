import type { Address } from "viem"
import { sipaGenerationOf, type SipaIntentName } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { SipaSweepRoute } from "@obsidion/sdk"
import { sipaSweepRoutes } from "@obsidion/front-core"
import { requireTupleField } from "../../config/oxideTuple"
import type { PageFacts } from "../../session/pageChain"

/**
 * The sweeps a SIPA needs for `intent`: every token the table its factory pins accepts, each through its settling row's
 * subsidy. A legacy SIPA has no table and sweeps `legacyToken` on `tuple`'s bridge alone.
 */
export async function getSipaSweepRoutes(
  page: PageFacts,
  tuple: OxideEnvTuple,
  sipaArgs: { recoveryCommitment: string } | { recoveryAddress: string },
  intent: SipaIntentName,
  legacyToken: string,
  /** The factory that deploys the SIPA. */
  sipaFactory: string,
): Promise<SipaSweepRoute[]> {
  if ("recoveryAddress" in sipaArgs) {
    return [
      {
        token: legacyToken as Address,
        portal: requireTupleField(tuple, "portal") as Address,
        depositSubsidy: requireTupleField(tuple, "depositSubsidy") as Address,
      },
    ]
  }
  const forwardingTable =
    sipaGenerationOf(tuple, sipaFactory)?.forwardingTable ??
    requireTupleField(tuple, "forwardingTable")
  const table = await page.chain.sipaDeploymentTable(forwardingTable).read()
  return sipaSweepRoutes(table, page.config.l1ChainId, intent, sipaFactory)
}
