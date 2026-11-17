import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { readOxideTokenImmutables, type OxideTokenImmutables } from "@obsidion/sdk"
import type { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"

/**
 * The immutables of the token `portal` binds. A bridge's published ones stand once the portal
 * agrees on the two values it holds itself; a token with none published is read from the portal.
 */
export async function portalTokenImmutables(
  portal: OxidePortalContract,
  published: OxideEnvTuple["l2TokenImmutables"],
): Promise<OxideTokenImmutables> {
  if (!published) return await readOxideTokenImmutables(portal)
  const [teeRegistry, maxNoteAmount] = await Promise.all([
    portal.getTeeRegistry(),
    portal.getTxAmountCap(),
  ])
  if (
    teeRegistry.toString().toLowerCase() !== published.teeRegistry.toLowerCase() ||
    maxNoteAmount !== BigInt(published.maxNoteAmount)
  ) {
    const detail = `Published L2 token immutables disagree with portal ${portal.address}`
    throw new Error(detail) // debt-check-ignore: moved from web-wallet, which keeps its failure
  }
  return {
    ...published,
    portal: EthAddress.fromString(published.portal),
    teeRegistry,
    maxNoteAmount,
  }
}
