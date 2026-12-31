import { type BroadcastL1Operation, L1OperationConditionKind } from './l1_operation_calldata.js';

import { type Abi, type Hex, getAbiItem, parseAbi, toFunctionSelector } from 'viem';

import { OxidePortalAbi } from '@oxide/l1-contracts/artifacts.js';
import { decodeSipaSweepOperation } from './sipa_sweep_operation.js';

export type L1OperationKind = 'withdrawal_finalization' | 'refund' | 'sweep' | 'other';

function selectors(abi: Abi, names: string[]): Set<Hex> {
  return new Set(names.map(name => toFunctionSelector(getAbiItem({ abi, name }) as never)));
}

/**
 * The single-deposit refund of a portal from before batched frozen deposit refunds, and the error it reverts with on a
 * bad proof. A relayer still relays it from such a frozen portal during a migration.
 */
export const LegacyFrozenDepositRefundAbi = parseAbi([
  'struct RefundFrozenDepositArgs { address executor; bytes userPayload; bytes relayerPayload; uint256 amount; bytes32 siloedNullifier; bytes proof; bytes teeSignature; }',
  'function refundFrozenDeposit(RefundFrozenDepositArgs _args)',
  'error OxidePortal__InvalidFrozenDepositRefundProof()',
]);

const REFUND_SELECTORS = new Set([
  ...selectors(OxidePortalAbi, ['refundFrozenNotes', 'refundFrozenDeposits', 'refundUnprocessedDeposit']),
  ...selectors(LegacyFrozenDepositRefundAbi, ['refundFrozenDeposit']),
]);

/** The kind of a broadcast L1 operation, from its condition and calldata only. */
export function classifyL1Operation(operation: BroadcastL1Operation): L1OperationKind {
  if (operation.condition.kind === L1OperationConditionKind.MessageInOutbox) {
    return 'withdrawal_finalization';
  }
  if (decodeSipaSweepOperation(operation) !== undefined) {
    return 'sweep';
  }
  const selector = `0x${operation.calldata.subarray(0, 4).toString('hex')}` as Hex;
  if (REFUND_SELECTORS.has(selector)) {
    return 'refund';
  }
  return 'other';
}
