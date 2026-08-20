/**
 * Flat gas declaration for ClaimFPC-sponsored txs.
 *
 * The circuit bounds what a sponsored tx DECLARES (`(gas_limits + teardown_gas_limits) x
 * max_fees_per_gas`) against the batch budget — under the single-OPEN-entry policy, the entrypoint
 * overhead plus the OPEN entry's per-batch `max_fee`, which the deploy prices from these same
 * shared cap constants. Declaring exactly the caps makes the assert reduce to the one comparison
 * it is meant to be: the tx's fee-per-gas against the fee-per-gas the FPC sponsors at. Left to
 * default, upstream declares the network's per-tx admission ceiling, an order of magnitude above
 * the caps, and every sponsored tx would be rejected at any base fee.
 *
 * Declaring the full caps costs nothing: a private tx is charged its METERED gas, not its declared
 * limits, and teardown (charged at its limit) is zero — no sponsorable call registers a public
 * teardown function. The declared fee-per-gas (`completeFeeOptions`: worst-case predicted min fee
 * plus padding) is the only variable, and sponsorship pauses when it climbs past the config's
 * ceiling — the drain brake the immutable config is meant to have.
 */
import { Gas } from "@aztec/stdlib/gas"
import {
  CLAIM_FPC_MAX_BATCH_DA_GAS,
  CLAIM_FPC_MAX_BATCH_L2_GAS,
} from "@obsidion/core/constants"

/** The `fee` to send a sponsored batch with: `{ fee: claimFpcSponsoredFee() }`. */
export function claimFpcSponsoredFee(): {
  gasSettings: { gasLimits: Gas; teardownGasLimits: Gas }
} {
  return {
    gasSettings: {
      gasLimits: new Gas(CLAIM_FPC_MAX_BATCH_DA_GAS, CLAIM_FPC_MAX_BATCH_L2_GAS),
      teardownGasLimits: Gas.empty(),
    },
  }
}
