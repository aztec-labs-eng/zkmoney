// The Broadcaster calls that need no generated bindings. They are typed against structural slices of the
// contract interface, so clients that do not build `@oxide/noir-contracts.js` can call them with their own bindings.
import { EthAddress } from '@aztec-labs/aztec.js/addresses';
import type { ContractFunctionInteraction } from '@aztec-labs/aztec.js/contracts';
import type { Fr } from '@aztec-labs/aztec.js/fields';

import { packBytesToFields } from '@oxide/oxide-lib/field_bytes.js';
import {
  type BroadcastL1Operation,
  type L1OperationBroadcastTier,
  L1OperationCondition,
  encodeL1OperationCalldata,
} from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { L1_OPERATION_CALLDATA_FIELDS_2K } from '@obsidion/core/constants';

/** The most operations {@link broadcastL1OperationBatch} carries. Mirrors the constant of the same name in the Broadcaster. */
export const MAX_L1_OPERATIONS_PER_BATCH = 8;

/** The slice of the Broadcaster bindings that {@link broadcastL1Operation} uses: one method per size tier. */
export interface L1OperationBroadcaster {
  methods: {
    [M in L1OperationBroadcastTier['method']]: (
      target: EthAddress,
      payoutToken: EthAddress,
      bytesLen: number,
      fields: Fr[],
      condition: L1OperationCondition,
    ) => ContractFunctionInteraction;
  };
}

/** The slice of the Broadcaster bindings that {@link broadcastL1OperationPair} uses. */
export interface L1OperationPairBroadcaster {
  methods: {
    ['broadcast_l1_operation_pair_2k']: (
      targets: EthAddress[],
      payoutTokens: EthAddress[],
      bytesLens: number[],
      fields: Fr[][],
      conditions: L1OperationCondition[],
    ) => ContractFunctionInteraction;
  };
}

/** The slice of the Broadcaster bindings that {@link broadcastL1OperationBatch} uses. */
export interface L1OperationBatchBroadcaster {
  methods: {
    ['broadcast_l1_operation_batch_2k']: (
      targets: EthAddress[],
      payoutTokens: EthAddress[],
      bytesLens: number[],
      fields: Fr[][],
      conditions: L1OperationCondition[],
      count: number,
    ) => ContractFunctionInteraction;
  };
}

/** Broadcast an L1 operation in the smallest size tier that fits its calldata. */
export function broadcastL1Operation(
  broadcaster: L1OperationBroadcaster,
  operation: BroadcastL1Operation,
): ContractFunctionInteraction {
  const { tier, bytesLen, fields } = encodeL1OperationCalldata(operation.calldata);
  return broadcaster.methods[tier.method](
    operation.target,
    operation.payoutToken,
    bytesLen,
    fields,
    operation.condition,
  );
}

export function broadcastL1OperationPair(
  broadcaster: L1OperationPairBroadcaster,
  operations: readonly [BroadcastL1Operation, BroadcastL1Operation],
): ContractFunctionInteraction {
  if (operations.length !== 2) {
    throw new Error('A paired broadcast requires exactly two operations.');
  }
  const fields = operations.map(operation => packBytesToFields(operation.calldata, L1_OPERATION_CALLDATA_FIELDS_2K));
  return broadcaster.methods.broadcast_l1_operation_pair_2k(
    operations.map(operation => operation.target),
    operations.map(operation => operation.payoutToken),
    operations.map(operation => operation.calldata.length),
    fields,
    operations.map(operation => operation.condition),
  );
}

/**
 * Broadcast 1 to {@link MAX_L1_OPERATIONS_PER_BATCH} operations in one call, each with calldata that fits the 2k tier.
 * The Broadcaster enqueues only the given operations, so an unused slot costs no public call.
 */
export function broadcastL1OperationBatch(
  broadcaster: L1OperationBatchBroadcaster,
  operations: readonly BroadcastL1Operation[],
): ContractFunctionInteraction {
  if (operations.length === 0 || operations.length > MAX_L1_OPERATIONS_PER_BATCH) {
    throw new Error(
      `A batch broadcast takes 1 to ${MAX_L1_OPERATIONS_PER_BATCH} operations, not ${operations.length}.`,
    );
  }
  const unused: BroadcastL1Operation = {
    target: EthAddress.ZERO,
    payoutToken: EthAddress.ZERO,
    calldata: Buffer.alloc(0),
    condition: L1OperationCondition.immediate(),
  };
  const slots = Array.from({ length: MAX_L1_OPERATIONS_PER_BATCH }, (_, i) => {
    if (i >= operations.length) {
      return unused;
    }
    const operation = operations[i];
    if (!operation) {
      throw new Error(`Missing L1 operation at batch index ${i}.`);
    }
    return operation;
  });
  return broadcaster.methods.broadcast_l1_operation_batch_2k(
    slots.map(slot => slot.target),
    slots.map(slot => slot.payoutToken),
    slots.map(slot => slot.calldata.length),
    slots.map(slot => packBytesToFields(slot.calldata, L1_OPERATION_CALLDATA_FIELDS_2K)),
    slots.map(slot => slot.condition),
    operations.length,
  );
}
