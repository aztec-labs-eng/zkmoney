import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { readOxideTokenImmutables, type OxideTokenImmutables } from "@obsidion/sdk"
import type { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { WalletError } from "../engine/errors"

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
    throw new WalletError(
      "config.invalid",
      `Published L2 token immutables disagree with portal ${portal.address}`,
    )
  }
  return {
    ...published,
    portal: EthAddress.fromString(published.portal),
    teeRegistry,
    maxNoteAmount,
  }
}
