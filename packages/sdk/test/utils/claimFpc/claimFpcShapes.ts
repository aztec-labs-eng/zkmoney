import { PROOF_FIELD_COUNT, VKEY_FIELD_COUNT } from "@obsidion/core/constants"
import {
  claimFpcSponsoredFee,
  type SponsorableCall,
} from "../../../src/feePaymentMethod/claimFpc/gas/claimFpcBatchGas.js"
import type { ClaimFpcPolicy } from "../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"

export function flavorCalls(flavor: string): SponsorableCall[] {
  const shape = flavor.slice(flavor.indexOf("[") + 1, -1)
  return shape.split(",").map((leg) => {
    const fn = leg.includes(".") ? leg.slice(leg.indexOf(".") + 1) : leg
    return {
      name: fn,
      ...(leg === "paylink_email.claim" || leg === "paylink_email.claim_to_l1"
        ? { args: new Array<unknown>(VKEY_FIELD_COUNT + PROOF_FIELD_COUNT) }
        : {}),
    }
  })
}

export function sponsoredFeeFor(policy: ClaimFpcPolicy, flavor: string) {
  return claimFpcSponsoredFee(policy, flavorCalls(flavor))
}
