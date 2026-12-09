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

/** What a TEE batch needs to check its plain withdrawals: the executor they pay, the plain or the stablecoin one. */
export interface PlainWithdrawalContext {
  executor: EthAddress
  /** The executor's `FEE()`, taken from each withdrawal. */
  fee: bigint
  /**
   * A relay request of a later tx releases the batch's withdrawals: they broadcast no finalization request, and
   * offer no relayer tip.
   */
  relayed?: boolean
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
 * Throw unless every withdrawal broadcasts its finalization request, so a relayer can finalize it, and a
 * plain withdrawal leaves the executor its relayer tip after the fee. The executor call reverts on L1 otherwise, and
 * nobody can release the burn.
 *
 * A relayed batch is the reverse: no withdrawal broadcasts a request, and a plain withdrawal offers no tip, which the
 * executor could pay to nobody.
 */
export function assertWalletWithdrawals(
  withdrawals: WithdrawOperation[],
  plainWithdrawal: PlainWithdrawalContext | undefined,
): void {
  if (withdrawals.length > 0 && !plainWithdrawal) {
    throw new Error("A withdrawal needs the deployment's plain withdrawal executor")
  }
  const relayed = plainWithdrawal?.relayed === true
  for (const withdrawal of withdrawals) {
    if (relayed && withdrawal.buildFinalizationRequestCall) {
      throw new Error("A relayed withdrawal broadcasts no finalization request")
    }
    if (!relayed && !withdrawal.buildFinalizationRequestCall) {
      throw new Error("A wallet withdrawal must broadcast its finalization request")
    }
    if (withdrawal.executor.equals(plainWithdrawal!.executor)) {
      const { relayerTip } = decodeWalletWithdrawalPayload(withdrawal.userPayload)
      if (relayed && relayerTip !== 0n) {
        throw new Error("A relayed withdrawal offers no relayer tip")
      }
      const assertTip =
        withdrawal.userPayload.length === STABLECOIN_PAYLOAD_BYTES
          ? assertStablecoinWithdrawalTip
          : assertPlainWithdrawalTip
      assertTip(withdrawal.amount, withdrawal.proverTip, relayerTip, plainWithdrawal!.fee)
    }
  }
}
