// Every wallet withdrawal settles into its deployment's PlainWithdrawalExecutor: the executor takes its fee, pays the
// relayer tip named in the user payload and forwards the rest to the payload's recipient.
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { WithdrawOperation } from "@oxide/oxide-client/l2_operations.js"
import {
  buildRecoveryData,
  buildSimulationFinalizationData,
} from "@oxide/oxide-client/submitted_withdrawal.js"
import { chunkRecoveryData } from "@oxide/oxide-lib/withdrawal_recovery_data.js"
import {
  assertPlainWithdrawalTip,
  decodePlainWithdrawalPayload,
} from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import {
  assertStablecoinWithdrawalTip,
  decodeStablecoinWithdrawalPayload,
  type StablecoinWithdrawalPayload,
} from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"

import type { Operation } from "../token/l2_operations.js"

export type { WithdrawOperation }

/** What a TEE batch needs to check its withdrawals: the executor they pay. */
export interface PlainWithdrawalContext {
  executor: EthAddress
  /**
   * The `FEE()` a plain or stablecoin executor takes from each withdrawal. Absent for a
   * `MultiStepExecutor`, whose route pays its own fee.
   */
  fee?: bigint
}

/** The stablecoin withdrawal executor's packed payload; the plain executor's is 64 bytes. */
const STABLECOIN_PAYLOAD_BYTES = 101

/**
 * The recipient and relayer tip of a plain withdrawal's payload, in the layout of the executor that reads it, and a
 * stablecoin payload's route, minimum and gas share. The length tells the two apart whatever executor address a burn
 * named, so a past executor reads too.
 */
export function decodeWalletWithdrawalPayload(payload: Buffer): {
  recipient: EthAddress
  relayerTip: bigint
  stablecoin?: Pick<StablecoinWithdrawalPayload, "route" | "minOut" | "daiForGas">
} {
  if (payload.length !== STABLECOIN_PAYLOAD_BYTES) return decodePlainWithdrawalPayload(payload)
  const { recipient, relayerTip, route, minOut, daiForGas } =
    decodeStablecoinWithdrawalPayload(payload)
  return { recipient, relayerTip, stablecoin: { route, minOut, daiForGas } }
}

/** The recovery chunk events `op`'s burn emits. */
export function withdrawalRecoveryChunks(op: WithdrawOperation): number {
  const [data] = buildRecoveryData([op], [buildSimulationFinalizationData(op)])
  return chunkRecoveryData(data!).length
}

/** The withdrawals a batch declares, in the order the token emits them: its withdraw operations and
 *  the withdrawals nested in its outer calls. */
export function declaredWithdrawals(operations: Operation[]): WithdrawOperation[] {
  return operations.flatMap((op) => {
    if (op.kind === "withdraw") return [op]
    if (op.kind === "outerCall") return op.withdrawals ?? []
    return []
  })
}

/**
 * Throw unless every withdrawal pays the executor `plainWithdrawal` names and broadcasts its finalization request, so
 * a relayer can finalize it, and one through a fee-taking executor leaves it the relayer tip after the fee. The
 * executor call reverts on L1 otherwise, and nobody can release the burn.
 */
export function assertWalletWithdrawals(
  withdrawals: WithdrawOperation[],
  plainWithdrawal: PlainWithdrawalContext | undefined,
): void {
  for (const withdrawal of withdrawals) {
    if (!plainWithdrawal || !withdrawal.executor.equals(plainWithdrawal.executor)) {
      throw new Error("A withdrawal pays an executor its batch does not name")
    }
    if (!withdrawal.buildFinalizationRequestCall) {
      throw new Error("A wallet withdrawal must broadcast its finalization request")
    }
    if (plainWithdrawal.fee !== undefined) {
      const { relayerTip } = decodeWalletWithdrawalPayload(withdrawal.userPayload)
      const assertTip =
        withdrawal.userPayload.length === STABLECOIN_PAYLOAD_BYTES
          ? assertStablecoinWithdrawalTip
          : assertPlainWithdrawalTip
      assertTip(withdrawal.amount, withdrawal.proverTip, relayerTip, plainWithdrawal.fee)
    }
  }
}
