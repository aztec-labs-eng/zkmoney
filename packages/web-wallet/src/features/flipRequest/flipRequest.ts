/** What the flip request screens read off a request and its flip; every clock is an argument. */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import type { RequestInlinePacket } from "@obsidion/front-core"
import { DRAND_EVMNET_GENESIS, roundPublishedAt, type FlipRequestLink } from "@obsidion/sdk"

/** The flip a request link offers, refused when its requester never opted it in. */
export function flipLinkOf(packet: RequestInlinePacket): FlipRequestLink {
  if (!packet.flipClassId || !packet.requesterAddress || !packet.tokenAddress)
    throw new WalletError("flipRequest.notOptedIn")
  return {
    requestId: Fr.fromString(packet.requestId),
    requester: AztecAddress.fromStringUnsafe(packet.requesterAddress),
    token: AztecAddress.fromStringUnsafe(packet.tokenAddress),
    amount: packet.amountAtomic,
    classId: Fr.fromString(packet.flipClassId),
  }
}

/** When drand publishes `round` on evmnet, the clock every flip request runs on, ms. */
export const flipLandsAt = (round: bigint): number =>
  Number(roundPublishedAt(DRAND_EVMNET_GENESIS, round)) * 1000

/** Who this account is to a request: the one who asked, or someone who may pay it. */
export type FlipRole = "requester" | "payer"

/** How a settled flip went for `role`: heads pays the requester twice the request, tails costs the payer nothing. */
export function flipWon(role: FlipRole, heads: boolean): boolean {
  return role === "requester" ? heads : !heads
}
