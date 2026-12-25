import type { EthAddress } from '@aztec-labs/aztec.js/addresses';
import type { ContractFunctionInteraction } from '@aztec-labs/aztec.js/contracts';
import type { TxHash } from '@aztec-labs/aztec.js/tx';

import {
  type BroadcastL1Operation,
  L1OperationCondition,
  computeL1OperationId,
} from '@obsidion/l1-contracts/l1_operation_calldata.js';
import {
  type WithdrawalFinalizationData,
  encodeFinalizationData,
} from '@oxide/oxide-lib/withdrawal_finalization_data.js';

import {
  type L1OperationBatchBroadcaster,
  type L1OperationBroadcaster,
  broadcastL1Operation,
  broadcastL1OperationBatch,
} from './broadcaster_calls.js';

/**
 * The parameters of the call that broadcasts the finalization request of a withdrawal. The builders below set the other
 * fields of the L1 operation: the request as calldata, and the `MessageInOutbox` condition.
 */
export interface FinalizationRequestBroadcastParams {
  /** The Broadcaster that the initiation tx calls. */
  broadcaster: L1OperationBroadcaster;
  /** The portal that releases the withdrawal. The L1 operation targets it, unless `target` is set. */
  portal: EthAddress;
  /**
   * The contract that the L1 operation targets in place of `portal`. It forwards the withdrawal to `portal`, such as the
   * withdrawal subsidy of the stablecoin withdrawal executor, which also pays the relayer's gas.
   * `buildStablecoinWithdrawal` sets it.
   */
  target?: EthAddress;
  /** The token that the withdrawal's executor pays the relayer tip in. */
  payoutToken: EthAddress;
}

/** The parameters of the one call that broadcasts the finalization requests of several withdrawals. */
export interface FinalizationRequestBatchParams extends FinalizationRequestBroadcastParams {
  broadcaster: L1OperationBroadcaster & L1OperationBatchBroadcaster;
}

/**
 * The L1 operation that carries the finalization request. Any relayer can execute it when the withdrawal message is in
 * the outbox. Its calldata is the request, not the portal call: the relayer builds the portal call from the request.
 */
export function buildFinalizationRequestOperation(
  { portal, target, payoutToken }: FinalizationRequestBroadcastParams,
  finalizationData: WithdrawalFinalizationData,
): BroadcastL1Operation {
  return {
    target: target ?? portal,
    payoutToken,
    calldata: encodeFinalizationData(finalizationData),
    condition: L1OperationCondition.messageInOutbox(),
  };
}

/**
 * The Broadcaster call that broadcasts the request. Put it in the initiation tx: a relayer verifies a request against
 * the tx that broadcast it.
 */
export function buildFinalizationRequestCall(
  params: FinalizationRequestBroadcastParams,
  finalizationData: WithdrawalFinalizationData,
): ContractFunctionInteraction {
  return broadcastL1Operation(params.broadcaster, buildFinalizationRequestOperation(params, finalizationData));
}

/** The one Broadcaster call that broadcasts a request for each entry of `finalizationData`, in order. */
export function buildFinalizationRequestBatchCall(
  params: FinalizationRequestBatchParams,
  finalizationData: WithdrawalFinalizationData[],
): ContractFunctionInteraction {
  return broadcastL1OperationBatch(
    params.broadcaster,
    finalizationData.map(data => buildFinalizationRequestOperation(params, data)),
  );
}

/**
 * The `buildFinalizationRequestCall` hook of a `WithdrawOperation` that broadcasts its finalization request with
 * `params`. `submit` puts the call in the initiation tx.
 */
export function finalizationRequestCallFor(
  params: FinalizationRequestBroadcastParams,
): (finalizationData: WithdrawalFinalizationData) => ContractFunctionInteraction {
  return finalizationData => buildFinalizationRequestCall(params, finalizationData);
}

/** The finalization request that the initiation tx `txHash` broadcast for a withdrawal, and its L1 operation id. */
export function finalizationRequestOf(
  params: FinalizationRequestBroadcastParams,
  finalizationData: WithdrawalFinalizationData,
  txHash: TxHash,
): { operation: BroadcastL1Operation; operationId: `0x${string}` } {
  const operation = buildFinalizationRequestOperation(params, finalizationData);
  return { operation, operationId: computeL1OperationId(operation, txHash) };
}
