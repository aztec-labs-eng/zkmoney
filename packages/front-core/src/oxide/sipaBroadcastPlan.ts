import {
  isAllZeroHex,
  type OxideDeploymentTable,
  type OxideTableRow,
  type SipaIntentName,
} from "@obsidion/core/oxide"
import type { SipaSweepRoute } from "@obsidion/sdk"
import type { Address } from "viem"
import { depositTokenRoutes } from "./depositTokenRoutes"

/** What one SIPA broadcast for an intent publishes: a sweep per token the table accepts, and the rows they settle on. */
export interface SipaBroadcastPlan {
  /** One per accepted token, each through its settling row's subsidy. */
  routes: SipaSweepRoute[]
  /** Each settling row once, in table order. The recipient hears of the SIPA on each row's L2 token. */
  rows: OxideTableRow[]
}

/**
 * The sweeps a SIPA of `table` needs so that every token it accepts for `intent` is swept: relayers never rewrite an
 * operation, so a token the broadcast leaves out stays at the address. A registration or metadata update settles on
 * the fee token's row alone.
 */
export function sipaBroadcastPlan(
  table: OxideDeploymentTable,
  chainId: number | bigint,
  intent: SipaIntentName,
): SipaBroadcastPlan {
  const accepted = depositTokenRoutes(table, chainId, intent)
  if (!accepted.length) {
    throw new Error(`The forwarding table routes no ${intent} sweep of any token`)
  }
  const routes = accepted.map(({ token, row }): SipaSweepRoute => {
    const { depositSubsidy } = row.bridge.tuple
    if (!depositSubsidy || isAllZeroHex(depositSubsidy)) {
      throw new Error(`Bridge ${row.bridge.key ?? row.bridge.portal} publishes no deposit subsidy`)
    }
    return {
      token,
      portal: row.bridge.portal as Address,
      depositSubsidy: depositSubsidy as Address,
    }
  })
  const rows = table.rows.filter((row) => accepted.some((route) => route.row === row))
  return { routes, rows }
}
