import { OxidePortalAbi } from "@oxide/l1-contracts"
import { erc4626Abi, type Address, type PublicClient } from "viem"
import { SHARE, apyFromSsr } from "./savingsMath"
import type { SavingsPosition } from "./types"

type Reader = Pick<PublicClient, "readContract">

const ssrAbi = [
  {
    type: "function",
    name: "ssr",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
] as const

/** The sUSDS vault behind a Sky deployment's portal. */
export const readSavingsVault = (client: Reader, portal: Address): Promise<Address> =>
  client.readContract({
    address: portal,
    abi: OxidePortalAbi,
    functionName: "UNDERLYING",
  }) as Promise<Address>

/** What `shares` of the vault are worth, the vault's share price, and the rate they grow at. */
export async function readSavingsPosition(
  client: Reader,
  vault: Address,
  shares: bigint,
  now: number = Date.now(),
): Promise<SavingsPosition> {
  const toAssets = (amount: bigint) =>
    client.readContract({
      address: vault,
      abi: erc4626Abi,
      functionName: "convertToAssets",
      args: [amount],
    })
  const [value, sharePrice, ssr] = await Promise.all([
    toAssets(shares),
    toAssets(SHARE),
    client
      .readContract({ address: vault, abi: ssrAbi, functionName: "ssr" })
      .catch(() => undefined),
  ])
  return {
    shares,
    value,
    sharePrice,
    ...(ssr === undefined ? {} : { apy: apyFromSsr(ssr) }),
    readAt: now,
  }
}
