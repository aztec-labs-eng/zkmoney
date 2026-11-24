/** The clients an ether.fi check reads: the factory on Ethereum mainnet, and on Optimism. */
import { createPublicClient, http } from "viem"
import { mainnet, optimism } from "viem/chains"
import { Network } from "@obsidion/core/constants"
import type { WebWalletConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import type { EtherfiCheckDeps, EtherfiReader } from "@obsidion/front-core"

/** Open RPCs that serve browsers from any origin, for builds that name none of their own. */
export const PUBLIC_MAINNET_RPC_URL = "https://ethereum-rpc.publicnode.com"
export const PUBLIC_OPTIMISM_RPC_URL = "https://optimism-rpc.publicnode.com"

/**
 * The mainnet client to ask: the wallet's own L1 client on mainnet, else a mainnet RPC of its own,
 * since a testnet or sandbox build's L1 client points at another chain.
 * `VITE_ETHEREUM_MAINNET_RPC_URL` names that RPC; the public one stands in otherwise.
 */
export function etherfiFactoryClient(config: WebWalletConfig): EtherfiReader {
  if (config.network === Network.MAINNET) return l1PublicClient(config)
  const url = import.meta.env.VITE_ETHEREUM_MAINNET_RPC_URL || PUBLIC_MAINNET_RPC_URL
  return createPublicClient({ chain: mainnet, transport: http(url, { timeout: 15_000 }) })
}

/** `VITE_OPTIMISM_RPC_URL` names the Optimism RPC; the public one stands in otherwise. */
export function etherfiOptimismClient(): EtherfiReader {
  const url = import.meta.env.VITE_OPTIMISM_RPC_URL || PUBLIC_OPTIMISM_RPC_URL
  return createPublicClient({ chain: optimism, transport: http(url, { timeout: 15_000 }) })
}

/** The live clients a check reads, built for each read. */
export const etherfiDeps = (config: WebWalletConfig): EtherfiCheckDeps => ({
  mainnet: etherfiFactoryClient(config),
  optimism: etherfiOptimismClient(),
})
