import { createPublicClient, http } from "viem"
import { mainnet, optimism } from "viem/chains"
import { Network } from "@obsidion/core/constants"
import type { PageChainConfig } from "../page/pageChain"
import type { EtherfiCheckDeps, EtherfiReader } from "./etherfiCheck"

export type EtherfiClientsConfig = Pick<
  PageChainConfig,
  "network" | "ethereumMainnetRpcUrl" | "optimismRpcUrl"
>

export const PUBLIC_MAINNET_RPC_URL = "https://ethereum-rpc.publicnode.com"
export const PUBLIC_OPTIMISM_RPC_URL = "https://optimism-rpc.publicnode.com"

export function etherfiFactoryClient(
  config: EtherfiClientsConfig,
  l1Client: () => EtherfiReader,
): EtherfiReader {
  if (config.network === Network.MAINNET) return l1Client()
  const url = config.ethereumMainnetRpcUrl || PUBLIC_MAINNET_RPC_URL
  return createPublicClient({ chain: mainnet, transport: http(url, { timeout: 15_000 }) })
}

export function etherfiOptimismClient(config: EtherfiClientsConfig): EtherfiReader {
  const url = config.optimismRpcUrl || PUBLIC_OPTIMISM_RPC_URL
  return createPublicClient({ chain: optimism, transport: http(url, { timeout: 15_000 }) })
}

export const etherfiDeps = (
  config: EtherfiClientsConfig,
  l1Client: () => EtherfiReader,
): EtherfiCheckDeps => ({
  mainnet: etherfiFactoryClient(config, l1Client),
  optimism: etherfiOptimismClient(config),
})
