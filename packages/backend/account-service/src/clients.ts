/**
 * viem L1 client for the domain signer's chain-time clock (DomainService.chainNow). The Registry
 * enforces NameClaim/waiver deadlines in block time, so the signer reads the latest block's
 * timestamp through this client rather than trusting service wall-clock time.
 */

import { type Chain, type PublicClient, createPublicClient, defineChain, http } from "viem"
import { foundry, mainnet, sepolia } from "viem/chains"

/** The supported L1 targets: mainnet, Sepolia, and local anvil (plan Q9). */
export function chainFor(chainId: bigint): Chain {
  switch (chainId) {
    case 1n:
      return mainnet
    case 11155111n:
      return sepolia
    case 31337n:
      return foundry
    default:
      return defineChain({
        id: Number(chainId),
        name: `l1-${chainId}`,
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: { default: { http: [] } },
      })
  }
}

export function createL1PublicClient(rpcUrl: string, chainId: bigint): PublicClient {
  return createPublicClient({ chain: chainFor(chainId), transport: http(rpcUrl), ccipRead: false })
}
