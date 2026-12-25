// What names one withdrawal of a burn, built the same way for a burn being sent and for one read back from chain.
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import type { TxHash } from "@aztec-labs/stdlib/tx"
import { computeWithdrawalId } from "@oxide/oxide-lib/hash.js"
import {
  encodeFinalizationData,
  type WithdrawalFinalizationData,
} from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import type { Hex } from "viem"
import type { SignedWithdrawal } from "../../obsidion/stagedExecution.js"

/** One withdrawal of a burn. The ID tells it from the burn's others, equal amounts included. */
export interface WithdrawalIdentity extends SignedWithdrawal {
  /** What the portal keys the withdrawal's release on. */
  withdrawalId: Hex
}

/** A withdrawal the enclave signed, or one recovered from its burn. */
export function signedWithdrawal(
  messageHash: Fr,
  data: WithdrawalFinalizationData,
): SignedWithdrawal {
  return {
    amount: data.amount,
    messageHash: messageHash.toString(),
    finalizationRequest: `0x${encodeFinalizationData(data).toString("hex")}`,
  }
}

export function withdrawalIdentity(
  txHash: TxHash,
  withdrawal: SignedWithdrawal,
): WithdrawalIdentity {
  const messageHash = Fr.fromHexString(withdrawal.messageHash)
  return { ...withdrawal, withdrawalId: computeWithdrawalId(txHash, messageHash).toString() }
}

/** Whether `withdrawals` are all of the ones whose IDs a burn attests, matched by ID. */
export function isWholeBurn(
  withdrawals: readonly Pick<WithdrawalIdentity, "withdrawalId">[],
  attested: readonly Hex[],
): boolean {
  const held = new Set(withdrawals.map(({ withdrawalId }) => withdrawalId))
  return held.size > 0 && held.size === attested.length && attested.every((id) => held.has(id))
}
