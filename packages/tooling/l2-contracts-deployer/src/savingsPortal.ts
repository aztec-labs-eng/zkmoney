/**
 * The sUSDS deployment paired with the pinned DAI deployment: the portal its Sky escrow factory
 * deposits into on a move in. Read on L1 so the profile lists Savings without a target naming the
 * portal, and can never list one the factory does not serve.
 */
import { SkyEscrowFactoryAbi } from "@oxide/experiments/sky/sky_savings.js"
import type { Address } from "viem"

/** The subset of a viem PublicClient the read touches — injectable for tests. */
export interface SkyFactoryReader {
  readContract(args: {
    address: Address
    abi: typeof SkyEscrowFactoryAbi
    functionName: "DAI_PORTAL" | "SUSDS_PORTAL"
  }): Promise<Address>
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Undefined where the entry names no Sky escrow factory: the tier then has no Savings. */
export async function readSavingsPortal(
  client: SkyFactoryReader,
  tuple: { portal: string; skyEscrowFactory?: string },
): Promise<Address | undefined> {
  const factory = tuple.skyEscrowFactory as Address | undefined
  if (!factory) return undefined
  const read = (functionName: "DAI_PORTAL" | "SUSDS_PORTAL") =>
    client.readContract({ address: factory, abi: SkyEscrowFactoryAbi, functionName })
  const [daiPortal, sUsdsPortal] = await Promise.all([read("DAI_PORTAL"), read("SUSDS_PORTAL")])
  if (!sameAddress(daiPortal, tuple.portal)) {
    throw new Error(
      `the Sky escrow factory ${factory} moves DAI through ${daiPortal}, not the pinned deployment ${tuple.portal}`,
    )
  }
  return sUsdsPortal
}
