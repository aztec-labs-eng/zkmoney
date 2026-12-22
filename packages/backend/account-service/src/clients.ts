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
import { readNameOf, readUserAddress } from "@obsidion/l1-contracts/name_registry.js"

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

export function createNameRegisteredReader(
  client: PublicClient,
  registry: Address,
): (nameHash: Hex) => Promise<boolean> {
  return async (nameHash) => (await readUserAddress(client, registry, nameHash)) !== zeroAddress
}

export function createAccountNamedReader(
  client: PublicClient,
  registry: Address,
): (account: Address) => Promise<boolean> {
  return async (account) => (await readNameOf(client, registry, account)) !== zeroHash
}
