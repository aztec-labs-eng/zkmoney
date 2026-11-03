import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ViemClient } from "@aztec-labs/ethereum/types"
import { OxidePortalContract } from "@oxide/l1-contracts"
import type { Address, PublicClient } from "viem"
import { readOxideTokenImmutables } from "../oxide/token/tokenRegistration.js"
import { TokenService } from "../services/token/TokenService.js"

/** Hands every token service the immutables of the stack's tokens, read from their L1 portals. */
export function shareStackTokenImmutables(
  client: PublicClient,
  ...tuples: { l2Token: string; portal: string }[]
): void {
  const portals = new Map(
    tuples.map((t) => [AztecAddress.fromStringUnsafe(t.l2Token).toString(), t.portal as Address]),
  )
  TokenService.setImmutablesSource(async (address) => {
    const portal = portals.get(address.toString())
    if (!portal) throw new Error(`The sandbox manifest names no token ${address}`)
    return readOxideTokenImmutables(
      new OxidePortalContract(client as unknown as ViemClient, portal),
    )
  })
}
