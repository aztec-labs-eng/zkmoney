/**
 * Gas limits a ClaimFPC-sponsored tx must declare: the FPC's own entrypoint overhead plus the
 * inventory marginal of every call in the batch — the same sum the circuit's whitelist prices into
 * `batch_max_fee`.
 *
 * WHY THE CLIENT HAS TO DECLARE THEM. `_assert_fee_within_max` (claim_fpc/src/main.nr) bounds
 * `(gas_limits + teardown_gas_limits) x max_fees_per_gas`, i.e. what the tx DECLARES, not what it
 * spends. Left to default, upstream declares the network's per-tx admission ceiling for a send and
 * three times the per-checkpoint processable maximum for a gas-estimation simulation — an order of
 * magnitude above any real sponsored batch, so ceilings derived from real gas reject every tx at
 * any base fee. Declaring the inventory makes the assert reduce to the one comparison it is meant
 * to be: the tx's fee-per-gas against the fee-per-gas the FPC sponsors at.
 *
 * The batch is bounded by the SAME numbers the deploy budgeted, so the headroom against a rising
 * base fee is exactly `config.max_fee_per_l2_gas / declared fee-per-gas`. Sponsorship pauses when
 * that reaches 1 — which is the drain brake the immutable config is meant to have, not a bug.
 *
 * Declared limits also bound execution: a batch whose real shape exceeds its inventory entry runs
 * out of gas instead of being sponsored. That is the same outcome the whitelist ceiling produces
 * (the fee assert would reject it), moved earlier and made explicit.
 */
import { Gas } from "@aztec/stdlib/gas"
import type { FunctionCall } from "@aztec/stdlib/abi"
import { PROOF_FIELD_COUNT, VKEY_FIELD_COUNT } from "@obsidion/core/constants"
import { deriveClaimFpcGasBudgets } from "./claimFpcGasBudgets.js"
import type { ClaimFpcMeasuredTx } from "./claimFpcGasTable.js"

/** A batched call as the gas inventory sees it: the whitelist-matched name plus the flattened
 * args, which disambiguate the flavors that share a name. */
export type SponsorableCall = Pick<FunctionCall, "name"> & { args?: readonly unknown[] }

/**
 * The sponsorable calls, keyed by the function name the whitelist matches on. `publish_da` is
 * zero: it only ever rides beside the operation whose DA it publishes, and that operation's entry
 * budgets the leg (matching its zero `max_fee` in the deployed whitelist).
 */
const MARGINAL_BY_FUNCTION: Record<string, keyof ReturnType<typeof deriveClaimFpcGasBudgets>> = {
  entrypoint_setup_intents_only: "mSetup",
  authorize_intents: "mAuth",
  recover_account: "mRecover",
  recover_account_setup: "mRecoverSetup",
  broadcast_sipa: "mSipa",
  transfer: "mTransfer",
  withdraw: "mWithdraw",
  deposit: "mPaylinkDeposit",
  claim: "mPaylinkClaim",
  // The email refund's policy entry reuses the claim budget (same escrow-note spend + payout,
  // one timestamp check instead of two + the registry view).
  refund_post_claim: "mPaylinkClaim",
}

const ZERO_MARGINAL_FUNCTIONS = new Set(["publish_da"])

/** Both paylink flavors name their claim `claim` (separate ByClass whitelist entries); the email
 * flavor is recognizable by the zkJWT vkey+proof riding its flattened args. The deposit needs no
 * split — both flavors share one budget. */
const isEmailClaim = (call: SponsorableCall): boolean =>
  call.name === "claim" && (call.args?.length ?? 0) >= VKEY_FIELD_COUNT + PROOF_FIELD_COUNT

/** Cached: the derivation runs every model-vs-measured cross-check, and the inputs are constants. */
let cached: ReturnType<typeof deriveClaimFpcGasBudgets> | undefined
const budgets = () => (cached ??= deriveClaimFpcGasBudgets())

/**
 * The inventory marginal of one batched call, by function name. Throws on anything the whitelist
 * has no entry for: the FPC would reject the batch in-circuit, and a silent zero would declare
 * limits too low to execute.
 */
export function claimFpcCallGas(call: SponsorableCall): ClaimFpcMeasuredTx {
  if (ZERO_MARGINAL_FUNCTIONS.has(call.name)) return { daGas: 0, l2Gas: 0 }
  const key = isEmailClaim(call) ? "mPaylinkEmailClaim" : MARGINAL_BY_FUNCTION[call.name]
  if (!key) {
    throw new Error(
      `ClaimFPC cannot sponsor "${call.name}" — no whitelist entry, so no gas budget. ` +
        "Sponsorable calls: " +
        [...Object.keys(MARGINAL_BY_FUNCTION), ...ZERO_MARGINAL_FUNCTIONS].join(", "),
    )
  }
  return budgets()[key]
}

/**
 * Whole-batch gas: the entrypoint overhead charged once, plus every call's marginal. Mirrors
 * `_entrypoint_preamble`'s `batch_max_fee` in gas terms, so pricing this at the config's
 * fee-per-gas reproduces the batch's budget exactly.
 */
export function claimFpcBatchGas(calls: SponsorableCall[]): ClaimFpcMeasuredTx {
  return calls.reduce<ClaimFpcMeasuredTx>(
    (total, call) => {
      const marginal = claimFpcCallGas(call)
      return { daGas: total.daGas + marginal.daGas, l2Gas: total.l2Gas + marginal.l2Gas }
    },
    { ...budgets().base },
  )
}

/**
 * The `fee` to send a sponsored batch with: `{ fee: claimFpcSponsoredFee(innerCalls) }`.
 *
 * The inventory is declared EXACTLY — no headroom. A private tx's gas is a pure function of its
 * countable side effects, so a batch shape costs what the model says it costs; the only variable is
 * the fee-per-gas the wallet declares (`completeFeeOptions`: worst-case predicted min fee plus
 * padding), and sponsorship pauses when that climbs past the config's. Padding the gas instead would
 * eat the ceiling's fee room to hide a mis-measured shape — and the private tail asserts
 * `gas_used.within(gas_limits)`, so a shape whose inventory is wrong must fail loudly here.
 *
 * Teardown is zero: no sponsorable call registers a public teardown function, and the assert sums
 * both dimensions, so the whole allowance rides `gasLimits`.
 *
 * Pass the calls of the SIMULATED batch. A staged send that appends `publish_da` while finalizing
 * needs no adjustment: the appended call's marginal is zero, and the operation entry that pays for
 * it already budgets the DA leg at its capsule ceiling.
 */
export function claimFpcSponsoredFee(calls: SponsorableCall[]): {
  gasSettings: { gasLimits: Gas; teardownGasLimits: Gas }
} {
  const gas = claimFpcBatchGas(calls)
  return {
    gasSettings: {
      gasLimits: new Gas(gas.daGas, gas.l2Gas),
      teardownGasLimits: Gas.empty(),
    },
  }
}
