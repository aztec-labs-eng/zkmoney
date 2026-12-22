import {
  isAllZeroHex,
  sipaGenerationOf,
  type OxideDeploymentTable,
  type SipaIntentName,
} from "@obsidion/core/oxide"
import type { SipaSweepRoute } from "@obsidion/sdk"
import type { Address } from "viem"
import { WalletError } from "../engine/errors"
import { depositTokenRoutes } from "./depositTokenRoutes"

export function sipaSweepRoutes(
  table: OxideDeploymentTable,
  chainId: number | bigint,
  intent: SipaIntentName,
  sipaFactory?: string,
): SipaSweepRoute[] {
  const accepted = depositTokenRoutes(table, chainId, intent)
  if (!accepted.length) {
    throw new WalletError(
      "config.invalid",
      `The forwarding table routes no ${intent} sweep of any token`,
    )
  }
  return accepted.map(({ token, row }) => {
    const { tuple } = row.bridge
    const forwardingTable = table.deployment.forwardingTable
    const depositSubsidy =
      (sipaFactory && sipaGenerationOf(tuple, { sipaFactory, forwardingTable })?.depositSubsidy) ||
      tuple.depositSubsidy
    if (!depositSubsidy || isAllZeroHex(depositSubsidy)) {
      throw new WalletError(
        "config.invalid",
        `Bridge ${row.bridge.key ?? row.bridge.portal} publishes no deposit subsidy`,
      )
    }
    return {
      token,
      portal: row.bridge.portal as Address,
      depositSubsidy: depositSubsidy as Address,
    }
  })
}
