import {
  DA_GAS_PER_FIELD,
  L2_GAS_PER_NOTE_HASH,
  L2_GAS_PER_NULLIFIER,
  L2_GAS_PER_PRIVATE_LOG,
  PRIVATE_TX_L2_GAS_OVERHEAD,
  PUBLIC_DATA_WRITE_LENGTH,
  TX_DA_GAS_OVERHEAD,
} from "@aztec/constants"
import type { ClaimFpcMeasuredTx } from "./claimFpcGasTable.js"

/**
 * Prices the ClaimFPC entrypoint's contribution to a sponsored tx through the kernel's metering
 * constants (the private-only branch of `meterGasUsed`): both entrypoints emit the same fixed side
 * effects — one nullifier (claim push / note pop), one SubscriptionNote hash, one fixed-length
 * delivery log — on top of the protocol's per-tx overhead (PRIVATE_TX_L2_GAS_OVERHEAD, the
 * tx-request nullifier, the fee-payer public-data write, TX_DA_GAS_OVERHEAD).
 *
 * The circuit charges the contract's own `CLAIM_FPC_OVERHEAD_GAS` global (`claimFpcOverheadGas()`),
 * and the config build asserts the two agree — and that both match the measured gas table — so a
 * metering constant that moves under an aztec bump fails the deploy instead of silently mispricing
 * every batch.
 *
 * Valid for the PRIVATE-ONLY pricing regime. If a whitelisted flavor ever enqueues a public call,
 * the whole tx reprices (PUBLIC_TX_L2_GAS_OVERHEAD + AVM per-side-effect rates, cf. aztec-kit's
 * fpc-gas-constants PRIVATE/PUBLIC split) — recompute this and the marginals for that regime
 * before whitelisting such a flavor.
 */

/** Emitted length (in fields) of the SubscriptionNote delivery log. Asserted against a real
 * sponsored tx's effects in the sdk's ClaimFPC overhead test. */
export const SUBSCRIPTION_NOTE_LOG_EMITTED_LENGTH = 16

export function meterClaimFpcOverheadGas(): ClaimFpcMeasuredTx {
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
