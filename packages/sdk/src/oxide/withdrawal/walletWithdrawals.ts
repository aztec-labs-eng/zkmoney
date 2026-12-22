// The checks every wallet withdrawal passes: it settles into its deployment's `MultiStepExecutor`, and a relayer can
// release it.
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { WithdrawOperation } from "@oxide/oxide-client/l2_operations.js"
import {
  buildRecoveryData,
  buildSimulationFinalizationData,
} from "@oxide/oxide-client/submitted_withdrawal.js"
import { chunkRecoveryData } from "@oxide/oxide-lib/withdrawal_recovery_data.js"

import type { Operation } from "../token/l2_operations.js"

export type { WithdrawOperation }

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
 * Throw unless every withdrawal pays `executor` and broadcasts its finalization request, so a relayer can finalize it.
 * Nobody can release the burn otherwise.
 */
export function assertWalletWithdrawals(
  withdrawals: WithdrawOperation[],
  executor: EthAddress | undefined,
): void {
  for (const withdrawal of withdrawals) {
    if (!executor || !withdrawal.executor.equals(executor)) {
      throw new Error("A withdrawal pays an executor its batch does not name")
    }
    if (!withdrawal.buildFinalizationRequestCall) {
      throw new Error("A wallet withdrawal must broadcast its finalization request")
    }
  }
}
