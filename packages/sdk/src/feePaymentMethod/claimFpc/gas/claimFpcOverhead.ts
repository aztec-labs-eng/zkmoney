import {
  DA_GAS_PER_FIELD,
  L2_GAS_PER_NOTE_HASH,
  L2_GAS_PER_NULLIFIER,
  L2_GAS_PER_PRIVATE_LOG,
  PRIVATE_TX_L2_GAS_OVERHEAD,
  PUBLIC_DATA_WRITE_LENGTH,
  TX_DA_GAS_OVERHEAD,
} from "@aztec-labs/constants"
import type { ClaimFpcMeasuredTx } from "./claimFpcGasTable.js"

export const SUBSCRIPTION_NOTE_LOG_EMITTED_LENGTH = 16

export function meterClaimFpcOverheadGas(): ClaimFpcMeasuredTx {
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
