import { type BroadcastL1Operation, L1OperationConditionKind } from './l1_operation_calldata.js';

import { type Abi, type Hex, getAbiItem, parseAbi, toFunctionSelector } from 'viem';

import { AcrossBridgeEscrowFactoryAbi, CCTPBridgeEscrowFactoryAbi, SwapEscrowFactoryAbi } from './artifacts.js';
import { OxidePortalAbi } from '@oxide/l1-contracts/artifacts.js';
import { decodeSipaSweepOperation, decodeSubsidizedDeployAndSweep } from './sipa_sweep_operation.js';
import { LegacySwapEscrowFactoryAbi } from './swap_on_withdraw.js';

export type L1OperationKind = 'withdrawal_finalization' | 'refund' | 'sweep' | 'swap' | 'bridge' | 'other';

function selectors(abi: Abi, names: string[]): Set<Hex> {
  return new Set(names.map(name => toFunctionSelector(getAbiItem({ abi, name }) as never)));
}

export const LegacyFrozenDepositRefundAbi = parseAbi([
  'struct RefundFrozenDepositArgs { address executor; bytes userPayload; bytes relayerPayload; uint256 amount; bytes32 siloedNullifier; bytes proof; bytes teeSignature; }',
  'function refundFrozenDeposit(RefundFrozenDepositArgs _args)',
  'error OxidePortal__InvalidFrozenDepositRefundProof()',
]);

const REFUND_SELECTORS = new Set([
  ...selectors(OxidePortalAbi, ['refundFrozenNotes', 'refundFrozenDeposits', 'refundUnprocessedDeposit']),
  ...selectors(LegacyFrozenDepositRefundAbi, ['refundFrozenDeposit']),
]);
export const SWAP_ESCROW_FACTORY_ABIS: Abi[] = [SwapEscrowFactoryAbi, LegacySwapEscrowFactoryAbi];
export const BRIDGE_ESCROW_FACTORY_ABIS: Abi[] = [CCTPBridgeEscrowFactoryAbi, AcrossBridgeEscrowFactoryAbi];

const SWAP_SELECTORS = new Set(SWAP_ESCROW_FACTORY_ABIS.flatMap(abi => [...selectors(abi, ['deployAndExecute'])]));
const BRIDGE_SELECTORS = new Set(BRIDGE_ESCROW_FACTORY_ABIS.flatMap(abi => [...selectors(abi, ['deployAndExecute'])]));

export function classifyL1Operation(operation: BroadcastL1Operation): L1OperationKind {
  if (operation.condition.kind === L1OperationConditionKind.MessageInOutbox) {
    return 'withdrawal_finalization';
  }
  if (decodeSubsidizedDeployAndSweep(operation) !== undefined || decodeSipaSweepOperation(operation) !== undefined) {
    return 'sweep';
  }
  const selector = `0x${operation.calldata.subarray(0, 4).toString('hex')}` as Hex;
  if (REFUND_SELECTORS.has(selector)) {
    return 'refund';
  }
  if (SWAP_SELECTORS.has(selector)) {
    return 'swap';
  }
  if (BRIDGE_SELECTORS.has(selector)) {
    return 'bridge';
  }
  return 'other';
}
