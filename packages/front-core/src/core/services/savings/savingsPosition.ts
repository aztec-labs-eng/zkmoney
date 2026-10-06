import { OxidePortalAbi } from "@oxide/l1-contracts"
import { erc4626Abi, type Address, type PublicClient } from "viem"
import { apyFromSsr } from "./savingsMath"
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

/** What `shares` of the vault are worth, and the rate they grow at. */
export async function readSavingsPosition(
  client: Reader,
  vault: Address,
  shares: bigint,
  now: number = Date.now(),
): Promise<SavingsPosition> {
  const [value, ssr] = await Promise.all([
    client.readContract({
      address: vault,
      abi: erc4626Abi,
      functionName: "convertToAssets",
      args: [shares],
    }),
    client
      .readContract({ address: vault, abi: ssrAbi, functionName: "ssr" })
      .catch(() => undefined),
  ])
  return { shares, value, ...(ssr === undefined ? {} : { apy: apyFromSsr(ssr) }), readAt: now }
}
