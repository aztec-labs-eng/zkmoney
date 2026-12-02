import type { Address } from "viem"
import { sipaGenerationOf, type SipaIntentName } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { isIntentDeployArgs, type SipaSweepDeployArgs, type SipaSweepRoute } from "@obsidion/sdk"
import type { ChainFacts } from "../../oxide/chainFacts"
import { sipaSweepRoutes } from "../../oxide/sipaSweepRoutes"
import { WalletError } from "../errors"
import type { PageChainConfig } from "../page/pageChain"
import { requireTupleField } from "../registration/registrationFacts"

/**
 * The sweeps a SIPA needs for `intent`: every token the table it commits to accepts, each through its settling row's
 * subsidy. A per-type factory pins its table. A legacy SIPA commits to no table and sweeps `legacyToken` on `tuple`'s
 * bridge alone.
 */
export async function getSipaSweepRoutes(
  page: {
    config: Pick<PageChainConfig, "l1ChainId">
    chain: Pick<ChainFacts, "sipaDeploymentTable">
  },
  tuple: OxideEnvTuple,
  sipaArgs: SipaSweepDeployArgs,
  intent: SipaIntentName,
  legacyToken: string,
  /** The SIPA's factory, when it is an earlier set's. */
  sipaFactory?: string,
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
  const forwardingTable = isIntentDeployArgs(sipaArgs)
    ? sipaArgs.forwardingTable
    : sipaFactory
    ? sipaGenerationOf(tuple, { sipaFactory })?.forwardingTable
    : tuple.forwardingTable
  if (!forwardingTable) {
    throw new WalletError("config.invalid", "the SIPA's set publishes no forwarding table")
  }
  const table = await page.chain.sipaDeploymentTable(forwardingTable).read()
  return sipaSweepRoutes(table, page.config.l1ChainId, intent, sipaFactory)
}
