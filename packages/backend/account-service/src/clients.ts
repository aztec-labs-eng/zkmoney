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

import type { FeeFloors, GasCaps } from "./config.js"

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

/**
 * Latest L1 block timestamp (seconds). The canonical service clock for anything EntryPoint
 * validates against block time — the local Aztec sandbox warps Anvil time ahead of wall time, so
 * signing deadlines off wall time would mismatch on-chain validity.
 */
export async function l1BlockTimestampSeconds(publicClient: PublicClient): Promise<number> {
  const block = await publicClient.getBlock({ blockTag: "latest" })
  const timestamp = Number(block.timestamp)
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new Error("could not read L1 block timestamp")
  }
  return timestamp
}

/**
 * Competitive fees for a bundler L1 tx: a floored tip and a base-fee-multiplied maxFee, both
 * bounded by the gas caps. No priority-fee RPC lookup — the floor is configured per deployment.
 */
export function computeL1Fees(
  baseFeePerGas: bigint,
  floors: FeeFloors,
  gasCaps: GasCaps,
): { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } {
  const tip = floors.tipFloorWei > gasCaps.maxPriorityFeePerGas ? gasCaps.maxPriorityFeePerGas : floors.tipFloorWei
  const headroom = (baseFeePerGas * floors.baseFeeMultiplierPct) / 100n + tip
  const capped = headroom > gasCaps.maxFeePerGas ? gasCaps.maxFeePerGas : headroom
  return { maxFeePerGas: capped > tip ? capped : tip, maxPriorityFeePerGas: tip }
}

/**
 * The bundler wallet client prices its own txs via a fee estimator on a CLONED chain — the one
 * chokepoint covering both the vendored `deployAccount` and the `handleOps` relay, neither of
 * which passes fee fields. The stock viem chain objects are module singletons; never mutate them.
 */
export function createBundlerWalletClient(
  account: LocalAccount,
  rpcUrl: string,
  chainId: bigint,
  floors: FeeFloors,
  gasCaps: GasCaps,
): WalletClient {
  const base = chainFor(chainId)
  const chain: Chain = {
    ...base,
    fees: {
      ...base.fees,
      estimateFeesPerGas: async ({ block, type }) => {
        // Legacy (non-1559) requests and blocks without a base fee fall back to viem's default.
        if (type !== "eip1559") return null
        const baseFee = block?.baseFeePerGas
        if (baseFee === null || baseFee === undefined) return null
        return computeL1Fees(baseFee, floors, gasCaps)
      },
    },
  }
  return createWalletClient({ account, chain, transport: http(rpcUrl) })
}
