import type { OxideDeploymentTable, SipaIntentName } from "@obsidion/core/oxide"
import type { Address } from "viem"
import { WalletError } from "../engine/errors"
import { depositTokenRoutes } from "./depositTokenRoutes"

/**
 * Every token a SIPA of `table` accepts for `intent`: each needs its own sweep. Relayers never rewrite an operation, so
 * a token the broadcast leaves out stays at the address. A registration or metadata update settles on the fee token's
 * row alone.
 */
export function sipaSweepTokens(
  table: OxideDeploymentTable,
  chainId: number | bigint,
  intent: SipaIntentName,
): Address[] {
  const accepted = depositTokenRoutes(table, chainId, intent)
  if (!accepted.length) {
    throw new WalletError(
      "config.invalid",
      `The forwarding table routes no ${intent} sweep of any token`,
    )
  }
  return accepted.map(({ token }) => token)
}
