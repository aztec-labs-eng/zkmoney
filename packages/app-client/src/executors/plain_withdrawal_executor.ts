import type { AztecAddress, EthAddress } from '@aztec-labs/aztec.js/addresses';
import type { Fr } from '@aztec-labs/aztec.js/fields';

import { PlainWithdrawalExecutorAbi } from '@obsidion/l1-contracts/artifacts.js';
import { assertPlainWithdrawalTip, encodePlainWithdrawalPayload } from '@obsidion/l1-contracts/plain_withdrawal_executor.js';

import type { PublicClient } from 'viem';

import type { WithdrawOperation } from '@oxide/oxide-client/l2_operations.js';
import { type FinalizationRequestBroadcastParams, finalizationRequestCallFor } from '../withdrawal_finalization_request.js';

export function readPlainWithdrawalFee(
  client: Pick<PublicClient, 'readContract'>,
  executor: EthAddress,
): Promise<bigint> {
  return client.readContract({
    address: executor.toString(),
    abi: PlainWithdrawalExecutorAbi,
    functionName: 'FEE',
  });
}

export interface WithdrawalExecutor {
  address: EthAddress;
  fee: bigint;
}

export interface PlainWithdrawalArgs {
  from: AztecAddress;
  executor: WithdrawalExecutor;
  recipient: EthAddress;
  relayerTip: bigint;
  amount: bigint;
  proverTip: bigint;
  finalizationRequestBroadcastParams?: FinalizationRequestBroadcastParams;
  recoveryMemo?: Buffer;
  authwitNonce?: Fr;
}

export function buildPlainWithdrawal(args: PlainWithdrawalArgs): WithdrawOperation {
  assertPlainWithdrawalTip(args.amount, args.proverTip, args.relayerTip, args.executor.fee);
  return {
    kind: 'withdraw',
    from: args.from,
    executor: args.executor.address,
    userPayload: encodePlainWithdrawalPayload({ recipient: args.recipient, relayerTip: args.relayerTip }),
    amount: args.amount,
    proverTip: args.proverTip,
    buildFinalizationRequestCall:
      args.finalizationRequestBroadcastParams && finalizationRequestCallFor(args.finalizationRequestBroadcastParams),
    recoveryMemo: args.recoveryMemo,
    authwitNonce: args.authwitNonce,
  };
}
