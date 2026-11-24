/** The clients an ether.fi check reads: the factory on Ethereum mainnet, and on Optimism. */
import { createPublicClient, http } from "viem"
import { mainnet, optimism } from "viem/chains"
import { Network } from "@obsidion/core/constants"
import type { PageChainConfig } from "../page/pageChain"
import type { EtherfiCheckDeps, EtherfiReader } from "./etherfiCheck"

/** What the clients are built from: the page's network, and the two RPCs a build may name. */
export type EtherfiClientsConfig = Pick<
  PageChainConfig,
  "network" | "ethereumMainnetRpcUrl" | "optimismRpcUrl"
>

/** Open RPCs that serve browsers from any origin, for builds that name none of their own. */
export const PUBLIC_MAINNET_RPC_URL = "https://ethereum-rpc.publicnode.com"
export const PUBLIC_OPTIMISM_RPC_URL = "https://optimism-rpc.publicnode.com"

/**
 * The mainnet client to ask: the page's own L1 client, `l1Client`, on mainnet, else a mainnet RPC
 * of its own, since a testnet or sandbox build's L1 client points at another chain.
 * `ethereumMainnetRpcUrl` names that RPC; the public one stands in otherwise.
 */
export function etherfiFactoryClient(
  config: EtherfiClientsConfig,
  l1Client: () => EtherfiReader,
): EtherfiReader {
  if (config.network === Network.MAINNET) return l1Client()
  const url = config.ethereumMainnetRpcUrl || PUBLIC_MAINNET_RPC_URL
  return createPublicClient({ chain: mainnet, transport: http(url, { timeout: 15_000 }) })
}

/** `optimismRpcUrl` names the Optimism RPC; the public one stands in otherwise. */
export function etherfiOptimismClient(config: EtherfiClientsConfig): EtherfiReader {
  const url = config.optimismRpcUrl || PUBLIC_OPTIMISM_RPC_URL
  return createPublicClient({ chain: optimism, transport: http(url, { timeout: 15_000 }) })
}

/** The live clients a check reads, built for each read, over the page's L1 client `l1Client`. */
export const etherfiDeps = (
  config: EtherfiClientsConfig,
  l1Client: () => EtherfiReader,
): EtherfiCheckDeps => ({
  mainnet: etherfiFactoryClient(config, l1Client),
  optimism: etherfiOptimismClient(config),
})
