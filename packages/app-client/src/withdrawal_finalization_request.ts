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

import { type L1OperationBroadcaster, broadcastL1Operation } from './broadcaster_calls.js';

export interface FinalizationRequestBroadcastParams {
  broadcaster: L1OperationBroadcaster;
  portal: EthAddress;
  target?: EthAddress;
  payoutToken: EthAddress;
}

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

export function buildFinalizationRequestCall(
  params: FinalizationRequestBroadcastParams,
  finalizationData: WithdrawalFinalizationData,
): ContractFunctionInteraction {
  return broadcastL1Operation(params.broadcaster, buildFinalizationRequestOperation(params, finalizationData));
}

export function finalizationRequestCallFor(
  params: FinalizationRequestBroadcastParams,
): (finalizationData: WithdrawalFinalizationData) => ContractFunctionInteraction {
  return finalizationData => buildFinalizationRequestCall(params, finalizationData);
}

export function finalizationRequestOf(
  params: FinalizationRequestBroadcastParams,
  finalizationData: WithdrawalFinalizationData,
  txHash: TxHash,
): { operation: BroadcastL1Operation; operationId: `0x${string}` } {
  const operation = buildFinalizationRequestOperation(params, finalizationData);
  return { operation, operationId: computeL1OperationId(operation, txHash) };
}
