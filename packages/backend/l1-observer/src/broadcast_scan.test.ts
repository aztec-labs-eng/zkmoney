import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { AztecAddress } from '@aztec-labs/stdlib/aztec-address';
import { type Tx, TxHash } from '@aztec-labs/stdlib/tx';

import { type BroadcastL1Operation, L1OperationCondition } from '@obsidion/l1-contracts/l1_operation_calldata.js';

import { expect, it, vi } from 'vitest';

import type { ObserverNode } from './aztec_node.js';
import { type BroadcastCursor, scanBroadcasts } from './broadcast_scan.js';
import { blockData } from './test_helpers.js';

const PROVEN = 100;

it('visits each operation of a transaction once, though every operation emits its own log', async () => {
  const txHash = TxHash.random();
  const operations: BroadcastL1Operation[] = [1, 2, 3].map(i => ({
    target: EthAddress.random(),
    payoutToken: EthAddress.random(),
    calldata: Buffer.of(i),
    condition: L1OperationCondition.immediate(),
  }));
  const log = { txHash, blockNumber: PROVEN + 1, blockTimestamp: 0n };
  const node = {
    getBlockData: (tag: string) => Promise.resolve(blockData(tag === 'proven' ? PROVEN : log.blockNumber)),
    getPublicLogsByTags: () => Promise.resolve([operations.map(() => log)]),
    getTxByHash: () => Promise.resolve({} as Tx),
  } as unknown as ObserverNode;
  const cursor: BroadcastCursor = { cursorByBroadcaster: {}, processedTxs: {} };
  const extract = vi.fn(() => Promise.resolve(operations));
  const visited: BroadcastL1Operation[] = [];

  await scanBroadcasts({ broadcaster: AztecAddress.fromNumberUnsafe(1), node, entries: [] }, cursor, {
    extract,
    visit: ({ operation }) => Promise.resolve(void visited.push(operation)),
  });

  expect(extract).toHaveBeenCalledTimes(1);
  expect(visited).toEqual(operations);
});
