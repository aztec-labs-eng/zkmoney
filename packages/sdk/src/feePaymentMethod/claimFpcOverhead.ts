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
 * The ClaimFPC entrypoint's contribution to any sponsored tx, computed from the kernel's metering
 * constants (the private-only branch of `meterGasUsed`). A code constant, not a deploy knob: both
 * entrypoints emit the same fixed side effects — one nullifier (claim push / note pop), one
 * SubscriptionNote hash, one fixed-length delivery log — on top of the protocol's per-tx overhead
 * (PRIVATE_TX_L2_GAS_OVERHEAD, the tx-request nullifier, the fee-payer public-data write, and
 * TX_DA_GAS_OVERHEAD). Only its fee conversion (x fee-per-gas) is instance policy.
 *
 * Whitelist derivation subtracts this from measured whole txs to get per-call marginals, and
 * prices it once per batch as the config's `overhead_max_fee`. The value is cross-checked against the
 * measured table at config build (see claimFpcConfig.ts), so a drifted protocol constant or a
 * stale table fails loudly.
 *
 * Valid for the PRIVATE-ONLY pricing regime. If a whitelisted flavor ever enqueues a public call,
 * the whole tx reprices (PUBLIC_TX_L2_GAS_OVERHEAD + AVM per-side-effect rates, cf. aztec-kit's
 * fpc-gas-constants PRIVATE/PUBLIC split) — recompute this and the marginals for that regime
 * before whitelisting such a flavor.
 */

/** Emitted length (in fields) of the SubscriptionNote delivery log. Pinned by the config-build
 * cross-check against the measured table. */
const SUBSCRIPTION_NOTE_LOG_EMITTED_LENGTH = 16

export function claimFpcOverheadGas(): ClaimFpcMeasuredTx {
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
