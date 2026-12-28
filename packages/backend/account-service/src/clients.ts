/**
 * viem L1 client for the domain signer's chain-time clock (DomainService.chainNow) and the L1 reads
 * it signs by. The Registry enforces NameClaim/waiver deadlines in block time, so the signer reads
 * the latest block's timestamp through this client rather than trusting service wall-clock time.
 */

import {
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  createPublicClient,
  defineChain,
  http,
  parseAbi,
  zeroAddress,
  zeroHash,
} from "viem"
import { foundry, mainnet, sepolia } from "viem/chains"
import { callSimulates } from "@obsidion/l1-contracts/l1_call.js"
import { readNameOf, readUserAddress } from "@obsidion/l1-contracts/name_registry.js"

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

const USED_TERMS_NONCES_ABI = parseAbi(["function usedTermsNonces(uint256) view returns (bool)"])

/** Whether `register()` burned a SignedTerms nonce: the terms ledger's proof that a name registered. */
export function createTermsConsumedReader(
  client: PublicClient,
  registrationController: Address,
): (nonce: bigint) => Promise<boolean> {
  return (nonce) =>
    client.readContract({
      address: registrationController,
      abi: USED_TERMS_NONCES_ABI,
      functionName: "usedTermsNonces",
      args: [nonce],
    })
}

/** Whether the NameRegistry holds `nameHash`: it reads a zero owner for a free name. */
export function createNameRegisteredReader(
  client: PublicClient,
  registry: Address,
): (nameHash: Hex) => Promise<boolean> {
  return async (nameHash) => (await readUserAddress(client, registry, nameHash)) !== zeroAddress
}

/** Whether a sweep of the factory runs on L1 now: false when it reverts, a throw when L1 did not answer. */
export function createSweepSimulator(
  client: PublicClient,
  sipaFactory: Address,
): (sweep: Hex) => Promise<boolean> {
  return (sweep) => callSimulates(client, { to: sipaFactory, data: sweep })
}

/** Whether `account` holds a name. `nameOf` never clears, and the sweep that registers a name also
 * takes the first deposit, so a set name proves that deposit. */
export function createAccountNamedReader(
  client: PublicClient,
  registry: Address,
): (account: Address) => Promise<boolean> {
  return async (account) => (await readNameOf(client, registry, account)) !== zeroHash
}
