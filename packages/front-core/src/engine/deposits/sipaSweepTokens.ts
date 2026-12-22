import type { Address } from "viem"
import { sipaGenerationOf, type SipaIntentName } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { isIntentDeployArgs, type SipaSweepDeployArgs } from "@obsidion/sdk"
import type { ChainFacts } from "../../oxide/chainFacts"
import { sipaSweepTokens } from "../../oxide/sipaSweepTokens"
import { WalletError } from "../errors"
import type { PageChainConfig } from "../page/pageChain"

/**
 * The tokens a SIPA needs a sweep of for `intent`: every one the table it commits to accepts. A per-type factory pins
 * its table. A legacy SIPA commits to no table and sweeps `legacyToken` alone.
 */
export async function getSipaSweepTokens(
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
): Promise<Address[]> {
  if ("recoveryAddress" in sipaArgs) return [legacyToken as Address]
  const forwardingTable = isIntentDeployArgs(sipaArgs)
    ? sipaArgs.forwardingTable
    : sipaFactory
    ? sipaGenerationOf(tuple, { sipaFactory })?.forwardingTable
    : tuple.forwardingTable
  if (!forwardingTable) {
    throw new WalletError("config.invalid", "the SIPA's set publishes no forwarding table")
  }
  const table = await page.chain.sipaDeploymentTable(forwardingTable).read()
  return sipaSweepTokens(table, page.config.l1ChainId, intent)
}
