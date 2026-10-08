import type { OxideEnvTuple } from "@obsidion/core/types"
import { SkyEscrowFactoryAbi } from "@oxide/experiments/sky/sky_savings.js"
import type { Address, PublicClient } from "viem"

/**
 * TEMPORARY, until staging's profile lists `assets` (#2338): the Sky portal the DAI deployment's
 * escrow factory moves to, so a front can find the sUSDS manifest entry without the profile naming
 * it. Undefined where the DAI entry names no factory.
 */
export async function discoverSavingsPortal(
  client: Pick<PublicClient, "readContract">,
  main: Pick<OxideEnvTuple, "skyEscrowFactory">,
): Promise<Address | undefined> {
  const factory = main.skyEscrowFactory as Address | undefined
  if (!factory) return undefined
  return client.readContract({
    address: factory,
    abi: SkyEscrowFactoryAbi,
    functionName: "SUSDS_PORTAL",
  }) as Promise<Address>
}
