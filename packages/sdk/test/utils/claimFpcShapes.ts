/**
 * A gas-table flavor key ("sponsor[authorize_intents,oxide_token.transfer,oxide_token.publish_da]")
 * IS a batch shape, so it also names the gas a production send declares for that batch. Parsing it
 * keeps the suites' declared limits in step with the table they measure, with nothing to restate.
 */
import { claimFpcSponsoredFee } from "../../src/feePaymentMethod/claimFpcBatchGas.js"

/** The FunctionCall names a flavor key carries, as `claimFpcCallGas` keys them. */
export function flavorCalls(flavor: string): { name: string }[] {
  const shape = flavor.slice(flavor.indexOf("[") + 1, -1)
  return shape.split(",").map((leg) => {
    const fn = leg.includes(".") ? leg.slice(leg.indexOf(".") + 1) : leg
    return { name: fn === "account_setup" ? "entrypoint_setup_intents_only" : fn }
  })
}

/** The `fee` a wallet would send this shape with. */
export function sponsoredFeeFor(flavor: string) {
  return claimFpcSponsoredFee(flavorCalls(flavor))
}
