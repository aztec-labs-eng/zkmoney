import type { EthAddress } from '@aztec-labs/aztec.js/addresses';

import { type BroadcastL1Operation, L1OperationCondition } from '@obsidion/l1-contracts/l1_operation_calldata.js';

import type { Hex } from 'viem';

export interface MigrationOperationArgs {
  subsidy: EthAddress;
  payoutToken: EthAddress;
  calldata: Hex;
}

export function buildMigrationOperation(args: MigrationOperationArgs): BroadcastL1Operation {
  return {
    target: args.subsidy,
    payoutToken: args.payoutToken,
    calldata: Buffer.from(args.calldata.slice(2), 'hex'),
    condition: L1OperationCondition.immediate(),
  };
}
