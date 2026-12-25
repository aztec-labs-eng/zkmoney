// Every wallet withdrawal settles into its deployment's PlainWithdrawalExecutor: the executor takes its fee, pays the
// relayer tip named in the user payload and forwards the rest to the payload's recipient.
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import { buildFinalizationRequestBatchCall } from "@obsidion/app-client/withdrawal_finalization_request.js"
import {
  type Operation as TokenOperationCall,
  type WithdrawOperation,
  withdrawalsOfOperation,
} from "@oxide/oxide-client/l2_operations.js"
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

/** What a TEE batch needs to check its plain withdrawals: the executor they pay, the plain or the stablecoin one. */
export interface PlainWithdrawalContext {
  executor: EthAddress
  /** The executor's `FEE()`, taken from each withdrawal. */
  fee: bigint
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

/**
 * The token calls a batch makes, in the order the token runs them: its own and those its outer
 * calls nest. A `withdrawBatch` broadcasts a request for each of its withdrawals in one call.
 */
export function tokenOperationsOf(operations: Operation[]): TokenOperationCall[] {
  return operations.flatMap((op): TokenOperationCall[] => {
    switch (op.kind) {
      case "outerCall":
        return op.withdrawals ?? []
      case "withdrawBatch":
        return [
          {
            ...op,
            buildFinalizationRequestCalls: (finalizationData) => [
              buildFinalizationRequestBatchCall(op.finalizationRequest, finalizationData),
            ],
          },
        ]
      default:
        return [op]
    }
  })
}

/** The withdrawals a batch declares, in the order the token emits them. */
export function declaredWithdrawals(operations: Operation[]): WithdrawOperation[] {
  return tokenOperationsOf(operations).flatMap(withdrawalsOfOperation)
}

/** Whether an operation says how to broadcast the finalization request of every withdrawal it makes. */
function broadcastsItsRequests(op: Operation): boolean {
  switch (op.kind) {
    case "transfer":
      return true
    case "withdraw":
      return op.buildFinalizationRequestCall !== undefined
    case "withdrawBatch":
      return op.finalizationRequest !== undefined && !("buildFinalizationRequestCalls" in op)
    case "outerCall":
      return (op.withdrawals ?? []).every(broadcastsItsRequests)
  }
}

/**
 * Throw unless every withdrawal broadcasts its finalization request, so a relayer can finalize it, and a
 * plain withdrawal leaves the executor its relayer tip after the fee. The executor call reverts on L1 otherwise, and
 * nobody can release the burn. A `withdrawBatch` with a builder of its own is refused: the builder could leave a
 * request out.
 */
export function assertWalletWithdrawals(
  operations: Operation[],
  plainWithdrawal: PlainWithdrawalContext | undefined,
): void {
  const withdrawals = declaredWithdrawals(operations)
  if (withdrawals.length > 0 && !plainWithdrawal) {
    throw new Error("A withdrawal needs the deployment's plain withdrawal executor")
  }
  if (!operations.every(broadcastsItsRequests)) {
    throw new Error("A wallet withdrawal must broadcast its finalization request")
  }
  for (const withdrawal of withdrawals) {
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
