import type { Address, PublicClient } from "viem"
import {
  sipaGenerationOf,
  type OxideDeploymentTable,
  type SipaIntentName,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { isIntentDeployArgs, readTokenBalanceAt, type SipaSweepDeployArgs } from "@obsidion/sdk"
import type { ChainFacts } from "../../oxide/chainFacts"
import { depositTokenRoutes } from "../../oxide/depositTokenRoutes"
import { WalletError } from "../errors"
import type { PageChainConfig } from "../page/pageChain"

/**
 * Every token a SIPA of `table` accepts for `intent`: each needs its own sweep. Relayers never
 * rewrite an operation, so a token the broadcast leaves out stays at the address. A registration or
 * metadata update settles on the fee token's row alone.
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

/**
 * The tokens `sipa` holds. A relayer runs a sweep as soon as it sees it, so a broadcast carries one
 * only for funds that have arrived.
 */
export async function heldSipaSweepTokens(
  l1: PublicClient,
  sipa: Address,
  tokens: readonly Address[],
): Promise<Address[]> {
  const balances = await Promise.all(
    tokens.map((token) => readTokenBalanceAt(l1, token, sipa, "latest")),
  )
  return tokens.filter((_, i) => balances[i]! > 0n)
}
