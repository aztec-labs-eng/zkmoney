import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  type ClaimFpcGateWitness,
} from "./claimSponsoredCall.js"

/** A sponsored batch: `subscribe` with the rail's gate on the user's first tx, `sponsor` after. */
export function buildClaimPayload(
  opts: Parameters<typeof buildClaimSponsorPayload>[0],
  gate: ClaimFpcGateWitness | undefined,
): Promise<ExecutionPayload> {
  return gate ? buildClaimSubscribePayload({ ...opts, gate }) : buildClaimSponsorPayload(opts)
}
