import {
  isAllZeroHex,
  sipaGenerationOf,
  type OxideDeploymentTable,
  type SipaIntentName,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { SipaSweepRoute } from "@obsidion/sdk"
import type { Address } from "viem"
import type { ChainFacts } from "./chainFacts"
import { depositTokenRoutes } from "./depositTokenRoutes"
import { requireTupleField } from "./oxideTupleField"

/**
 * The sweeps a SIPA of `table` needs so that every token it accepts for `intent` is swept, each through its settling
 * row's subsidy. Relayers never rewrite an operation, so a token the broadcast leaves out stays at the address. A
 * registration or metadata update settles on the fee token's row alone. A SIPA of an earlier set, named by its
 * `sipaFactory`, sweeps through that set's subsidies.
 */
export function sipaSweepRoutes(
  table: OxideDeploymentTable,
  chainId: number | bigint,
  intent: SipaIntentName,
  sipaFactory?: string,
): SipaSweepRoute[] {
  const accepted = depositTokenRoutes(table, chainId, intent)
  if (!accepted.length) {
    throw new Error(`The forwarding table routes no ${intent} sweep of any token`)
  }
  return accepted.map(({ token, row }) => {
    const { tuple } = row.bridge
    const forwardingTable = table.deployment.forwardingTable
    const depositSubsidy =
      (sipaFactory && sipaGenerationOf(tuple, { sipaFactory, forwardingTable })?.depositSubsidy) ||
      tuple.depositSubsidy
    if (!depositSubsidy || isAllZeroHex(depositSubsidy)) {
      throw new Error(`Bridge ${row.bridge.key ?? row.bridge.portal} publishes no deposit subsidy`)
    }
    return {
      token,
      portal: row.bridge.portal as Address,
      depositSubsidy: depositSubsidy as Address,
    }
  })
}

/**
 * The sweeps a SIPA needs for `intent`: every token the table it commits to accepts, each through its settling row's
 * subsidy. A legacy SIPA commits to no table and sweeps `legacyToken` on `tuple`'s bridge alone.
 */
export async function getSipaSweepRoutes(
  page: { config: { l1ChainId: number }; chain: Pick<ChainFacts, "sipaDeploymentTable"> },
  tuple: OxideEnvTuple,
  sipaArgs: { forwardingTable: string } | { recoveryAddress: string },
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
  const table = await page.chain.sipaDeploymentTable(sipaArgs.forwardingTable).read()
  return sipaSweepRoutes(table, page.config.l1ChainId, intent, sipaFactory)
}
