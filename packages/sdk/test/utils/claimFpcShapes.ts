/**
 * A gas-table flavor key ("sponsor[authorize_intents,oxide_token.transfer,oxide_token.publish_da]")
 * IS a batch shape, so it also names the calls a production send declares gas for. Parsing it keeps
 * the suites' declared limits in step with the table they measure, with nothing to restate — and it
 * follows the fixture's policy, so a suite on a per-call policy declares that policy's inventory
 * while an open one declares the flat caps.
 */
import { PROOF_FIELD_COUNT, VKEY_FIELD_COUNT } from "@obsidion/core/constants"
import { SIPA_INTENT_BROADCAST_TIERS } from "@oxide/oxide-lib/intent_payload.js"
import {
  claimFpcSponsoredFee,
  type SponsorableCall,
} from "../../src/feePaymentMethod/claimFpcBatchGas.js"
import type { ClaimFpcPolicy } from "../../src/feePaymentMethod/claimSponsoredCall.js"

/** A leg names the measured flavor; the inventory keys on the function the batch actually calls. */
const BUDGET_FUNCTION: Record<string, string> = {
  account_setup: "entrypoint_setup_intents_only",
  // The measured broadcast predates the payload tiers, which all share its budget.
  broadcast_sipa: SIPA_INTENT_BROADCAST_TIERS[0].method,
}

/** The calls a flavor key carries, as `claimFpcCallGas` keys them. An email claim gets the
 * arg-count shape the inventory disambiguates the flavors by. */
export function flavorCalls(flavor: string): SponsorableCall[] {
  const shape = flavor.slice(flavor.indexOf("[") + 1, -1)
  return shape.split(",").map((leg) => {
    const fn = leg.includes(".") ? leg.slice(leg.indexOf(".") + 1) : leg
    return {
      name: BUDGET_FUNCTION[fn] ?? fn,
      ...(leg === "paylink_email.claim"
        ? { args: new Array<unknown>(VKEY_FIELD_COUNT + PROOF_FIELD_COUNT) }
        : {}),
    }
  })
}

/** The `fee` a wallet would send this shape with under `policy`. */
export function sponsoredFeeFor(policy: ClaimFpcPolicy, flavor: string) {
  return claimFpcSponsoredFee(policy, flavorCalls(flavor))
}
