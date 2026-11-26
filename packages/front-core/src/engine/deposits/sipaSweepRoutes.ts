import type { Address } from "viem"
import { sipaGenerationOf, type SipaIntentName } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { SipaSweepRoute } from "@obsidion/sdk"
import type { ChainFacts } from "../../oxide/chainFacts"
import { sipaSweepRoutes } from "../../oxide/sipaSweepRoutes"
import type { PageChainConfig } from "../page/pageChain"
import { requireTupleField } from "../registration/registrationFacts"

/**
 * The sweeps a SIPA needs for `intent`: every token the table its factory pins accepts, each through its settling row's
 * subsidy. A legacy SIPA has no table and sweeps `legacyToken` on `tuple`'s bridge alone.
 */
export async function getSipaSweepRoutes(
  page: {
    config: Pick<PageChainConfig, "l1ChainId">
    chain: Pick<ChainFacts, "sipaDeploymentTable">
  },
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
