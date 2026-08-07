/**
 * A gas-table flavor key ("sponsor[authorize_intents,oxide_token.transfer,oxide_token.publish_da]")
 * IS a batch shape, so it also names the gas a production send declares for that batch. Parsing it
 * keeps the suites' declared limits in step with the table they measure, with nothing to restate.
 */
import { PROOF_FIELD_COUNT, VKEY_FIELD_COUNT } from "@obsidion/core/constants"
import {
  claimFpcSponsoredFee,
  type SponsorableCall,
} from "../../src/feePaymentMethod/claimFpcBatchGas.js"

/** The calls a flavor key carries, as `claimFpcCallGas` keys them. An email claim gets the
 * arg-count shape the inventory disambiguates the flavors by. */
export function flavorCalls(flavor: string): SponsorableCall[] {
  const shape = flavor.slice(flavor.indexOf("[") + 1, -1)
  return shape.split(",").map((leg) => {
    const fn = leg.includes(".") ? leg.slice(leg.indexOf(".") + 1) : leg
    return {
      name: fn === "account_setup" ? "entrypoint_setup_intents_only" : fn,
      ...(leg === "paylink_email.claim"
        ? { args: new Array<unknown>(VKEY_FIELD_COUNT + PROOF_FIELD_COUNT) }
        : {}),
    }
  })
}

/** The `fee` a wallet would send this shape with. */
export function sponsoredFeeFor(flavor: string) {
  return claimFpcSponsoredFee(flavorCalls(flavor))
}
