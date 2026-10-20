import type { Address } from "viem"
import type { SipaIntentName } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { SipaSweepRoute } from "@obsidion/sdk"
import { sipaBroadcastPlan } from "@obsidion/front-core"
import type { WebWalletConfig } from "../../config/env"
import { getSipaDeploymentTable, requireTupleField } from "../../config/oxideTuple"

/** What a SIPA broadcast sweeps, and the L2 tokens that carry its `SIPA` event. */
export interface SipaSweepPlan {
  routes: SipaSweepRoute[]
  l2Tokens: string[]
}

/**
 * The sweeps a SIPA needs for `intent`: every token the table it commits to accepts, each through its settling row's
 * subsidy, notified on each settling row's L2 token. A legacy SIPA commits to no table and sweeps `legacyToken` on
 * `tuple`'s bridge alone.
 */
export async function getSipaSweepPlan(
  config: WebWalletConfig,
  tuple: OxideEnvTuple,
  sipaArgs: { forwardingTable: string } | { recoveryAddress: string },
  intent: SipaIntentName,
  legacyToken: string,
): Promise<SipaSweepPlan> {
  if ("recoveryAddress" in sipaArgs) {
    return {
      routes: [
        {
          token: legacyToken as Address,
          portal: requireTupleField(tuple, "portal") as Address,
          depositSubsidy: requireTupleField(tuple, "depositSubsidy") as Address,
        },
      ],
      l2Tokens: [requireTupleField(tuple, "l2Token")],
    }
  }
  const table = await getSipaDeploymentTable(config, sipaArgs.forwardingTable)
  const { routes, rows } = sipaBroadcastPlan(table, config.l1ChainId, intent)
  return { routes, l2Tokens: rows.map((row) => row.bridge.l2Token) }
}
