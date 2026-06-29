/**
 * viem L1 clients for the a1 stack (plan U2). a2 needed no RPC; a1's paymaster
 * reads `getPaymasterHash`/`getPaymasterDeposit` and the bundler relays
 * `handleOps`, so both need a public client and the bundler needs a wallet client.
 * The bundler EOA's nonce is serialized in BundlerService (see NonceLock), not by
 * a viem account-level nonce manager.
 */

import {
  type Address,
  type Chain,
  type LocalAccount,
  type PublicClient,
  type WalletClient,
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
} from "viem"
import { foundry, mainnet, sepolia } from "viem/chains"

/**
 * Canonical ERC-4337 v0.8 EntryPoint. Hardcoded in OxideAccount bytecode, so it is
 * fixed — never config-driven (a drifting entrypoint breaks account validation).
 * The single source for the service call sites and the local-anvil harness.
 */
export const ENTRYPOINT = "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108" as Address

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

export function createBundlerWalletClient(
  account: LocalAccount,
  rpcUrl: string,
  chainId: bigint,
): WalletClient {
  return createWalletClient({ account, chain: chainFor(chainId), transport: http(rpcUrl) })
}
