import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { type BroadcastL1Operation, L1OperationCondition } from './l1_operation_calldata.js';

import { describe, expect, test } from 'vitest';
import { type Address, type Hex, encodeFunctionData } from 'viem';

import { OxidePortalAbi } from '@oxide/l1-contracts/artifacts.js';
import { encodeDepositIntentData } from './intent.js';
import { LegacyFrozenDepositRefundAbi, classifyL1Operation } from './l1_operation_kind.js';
import { buildSipaDeployAndSweepOperation, buildSipaSweepOperation } from './sipa_sweep_operation.js';

const ADDRESS = '0x1111111111111111111111111111111111111111' as Address;
const TOKEN = '0x5555555555555555555555555555555555555555' as Address;
const BYTES32 = `0x${'22'.repeat(32)}` as Hex;
const RECOVERY = `0x00${'77'.repeat(31)}` as Hex;
const BALANCE = L1OperationCondition.balance(EthAddress.fromString(TOKEN), EthAddress.fromString(ADDRESS));

const SWEEP = {
  sipa: ADDRESS,
  sweepArgs: { token: TOKEN, relayer: ADDRESS, intentData: encodeDepositIntentData(BYTES32), proofs: '0x' as Hex },
  payoutToken: TOKEN,
  condition: BALANCE,
};
const DEPLOY_ARGS = { intentHash: BYTES32, recoveryCommitment: RECOVERY, resweepable: true };
const DEPLOY_SWEEP = { ...SWEEP, sipaFactory: ADDRESS, deployArgs: DEPLOY_ARGS };
const EXECUTOR_CALL = { executor: ADDRESS, userPayload: '0x' as Hex, relayerPayload: '0x' as Hex, amount: 1n };

function operation(calldata: Hex, condition = L1OperationCondition.immediate()): BroadcastL1Operation {
  return {
    target: EthAddress.fromString(ADDRESS),
    payoutToken: EthAddress.fromString(TOKEN),
    calldata: Buffer.from(calldata.slice(2), 'hex'),
    condition,
  };
}

describe('classifyL1Operation', () => {
  test.each([
    ['refundFrozenNotes', { ...EXECUTOR_CALL, nullifiers: [BYTES32], proof: '0x', teeSignature: '0x' }],
    ['refundFrozenDeposits', { ...EXECUTOR_CALL, nullifiers: [BYTES32], proof: '0x', teeSignature: '0x' }],
    [
      'refundUnprocessedDeposit',
      {
        ...EXECUTOR_CALL,
        siloedNullifier: BYTES32,
        messageHash: BYTES32,
        messageLeafIndex: 3n,
        proof: '0x',
        teeSignature: '0x',
      },
    ],
  ] as const)('classifies %s as a refund', (functionName, args) => {
    const calldata = encodeFunctionData({ abi: OxidePortalAbi, functionName, args: [args] } as never);
    expect(classifyL1Operation(operation(calldata))).toBe('refund');
  });

  // A frozen portal from before batched refunds takes one nullifier, so its refund has another selector.
  test('classifies a single-deposit refundFrozenDeposit of an older portal as a refund', () => {
    const calldata = encodeFunctionData({
      abi: LegacyFrozenDepositRefundAbi,
      functionName: 'refundFrozenDeposit',
      args: [{ ...EXECUTOR_CALL, siloedNullifier: BYTES32, proof: '0x', teeSignature: '0x' }],
    });
    expect(calldata.slice(0, 10)).toBe('0x998b1475');
    expect(classifyL1Operation(operation(calldata))).toBe('refund');
  });

  test.each([
    [
      'a MessageInOutbox operation',
      'withdrawal_finalization',
      operation('0xab', L1OperationCondition.messageInOutbox()),
    ],
    ['a Multicall3 deposit deploy-and-sweep', 'sweep', buildSipaDeployAndSweepOperation(DEPLOY_SWEEP)],
    ['a direct sweep', 'sweep', buildSipaSweepOperation(SWEEP)],
    ['empty calldata', 'other', operation('0x')],
    ['unknown calldata', 'other', operation('0xdeadbeef00', BALANCE)],
  ])('classifies %s as %s', (_, kind, op) => {
    expect(classifyL1Operation(op)).toBe(kind);
  });
});
