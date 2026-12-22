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

export interface PlainWithdrawalContext {
  executor: EthAddress
  fee: bigint
}

const STABLECOIN_PAYLOAD_BYTES = 101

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

export function withdrawalRecoveryChunks(op: WithdrawOperation): number {
  const [data] = buildRecoveryData([op], [buildSimulationFinalizationData(op)])
  return chunkRecoveryData(data!).length
}

export function declaredWithdrawals(operations: Operation[]): WithdrawOperation[] {
  return operations.flatMap((op) => {
    if (op.kind === "withdraw") return [op]
    if (op.kind === "outerCall") return op.withdrawals ?? []
    return []
  })
}

export function assertWalletWithdrawals(
  withdrawals: WithdrawOperation[],
  plainWithdrawal: PlainWithdrawalContext | undefined,
): void {
  if (withdrawals.length > 0 && !plainWithdrawal) {
    throw new Error("A withdrawal needs the deployment's plain withdrawal executor")
  }
  for (const withdrawal of withdrawals) {
    if (!withdrawal.buildFinalizationRequestCall) {
      throw new Error("A wallet withdrawal must broadcast its finalization request")
    }
    if (withdrawal.executor.equals(plainWithdrawal!.executor)) {
      const { relayerTip } = decodeWalletWithdrawalPayload(withdrawal.userPayload)
      const assertTip =
        withdrawal.userPayload.length === STABLECOIN_PAYLOAD_BYTES
          ? assertStablecoinWithdrawalTip
          : assertPlainWithdrawalTip
      assertTip(withdrawal.amount, withdrawal.proverTip, relayerTip, plainWithdrawal!.fee)
    }
  }
}
