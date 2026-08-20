import {
  DA_GAS_PER_FIELD,
  L2_GAS_PER_NOTE_HASH,
  L2_GAS_PER_NULLIFIER,
  L2_GAS_PER_PRIVATE_LOG,
  PRIVATE_TX_L2_GAS_OVERHEAD,
  PUBLIC_DATA_WRITE_LENGTH,
  TX_DA_GAS_OVERHEAD,
} from "@aztec/constants"

/**
 * Prices the ClaimFPC entrypoint's contribution to a sponsored tx through the kernel's metering
 * constants (the private-only branch of `meterGasUsed`): both entrypoints emit the same fixed side
 * effects — one nullifier (claim push / note pop), one SubscriptionNote hash, one fixed-length
 * delivery log — on top of the protocol's per-tx overhead (PRIVATE_TX_L2_GAS_OVERHEAD, the
 * tx-request nullifier, the fee-payer public-data write, TX_DA_GAS_OVERHEAD).
 *
 * Informational under open sponsorship: the flat batch caps bound spend, and this is the floor
 * they must be sized above. `claimFpcGasInventory.test.ts` asserts the contract's own
 * `CLAIM_FPC_OVERHEAD_GAS` global equals this derivation, so a metering constant that moves under
 * an aztec bump fails loudly instead of leaving a stale artifact export.
 */

/** Emitted length (in fields) of the SubscriptionNote delivery log. Asserted against a real
 * sponsored tx's effects in the sdk's ClaimFPC overhead test. */
export const SUBSCRIPTION_NOTE_LOG_EMITTED_LENGTH = 16

export function meterClaimFpcOverheadGas(): { daGas: number; l2Gas: number } {
  // Tx-request nullifier + the FPC's own nullifier + the SubscriptionNote hash.
  const nullifiers = 2
  const noteHashes = 1
  const daFields =
    nullifiers + noteHashes + (SUBSCRIPTION_NOTE_LOG_EMITTED_LENGTH + 1) + PUBLIC_DATA_WRITE_LENGTH
  return {
    daGas: TX_DA_GAS_OVERHEAD + daFields * DA_GAS_PER_FIELD,
    l2Gas:
      PRIVATE_TX_L2_GAS_OVERHEAD +
      nullifiers * L2_GAS_PER_NULLIFIER +
      noteHashes * L2_GAS_PER_NOTE_HASH +
      L2_GAS_PER_PRIVATE_LOG,
  }
}
