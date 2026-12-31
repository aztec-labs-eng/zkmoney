import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { AztecAddress } from '@aztec-labs/stdlib/aztec-address';
import { TxHash } from '@aztec-labs/stdlib/tx';

import { OxidePortalAbi } from '@oxide/l1-contracts/abis/OxidePortal.js';
import { LegacyFrozenDepositRefundAbi } from '@obsidion/l1-contracts/l1_operation_kind.js';
import { MULTICALL3_ADDRESS, buildSipaSweepOperation } from '@obsidion/l1-contracts/sipa_sweep_operation.js';
import { type BroadcastL1Operation, L1OperationCondition } from '@obsidion/l1-contracts/l1_operation_calldata.js';

import { beforeAll, describe, expect, it } from 'vitest';
import {
  type Address,
  type Hex,
  type PublicClient,
  RawContractError,
  encodeErrorResult,
  encodeFunctionData,
} from 'viem';

import type { ObserverNode } from './aztec_node.js';
import type { Deadline } from './checks.js';
import { PORTAL, TOKEN, blockData, entry, manifestOf } from './test_helpers.js';
import {
  type TrackedOperationRow,
  type TrackedOperationState,
  type TrackedOperationStore,
  emptyTrackedOperationState,
} from './tracked_operation_store.js';
import { updateTrackedOperations } from './tracked_operations.js';

const NOW = 1_700_000_000;
const HEAD = 110;
const PROVEN = 100;
const CONFIG = {
  refundResimulateAfterSeconds: 3_600,
  rowTtlSeconds: 1_209_600,
  lookbackBlocks: 0,
};
const GAS = 100_000n;
const SIPA = '0x1111111111111111111111111111111111111111' as Address;
const EXECUTOR = '0x4444444444444444444444444444444444444444' as Address;
const SENDER = '0x000000000000000000000000000000000000dEaD';
const OLD_PORTAL = '0x0000000000000000000000000000000000000201' as Address;
const MIGRATION_EXECUTOR = '0x0000000000000000000000000000000000000302' as Address;
const NULLIFIER_A = `0x${'a1'.repeat(32)}` as Hex;
const NULLIFIER_B = `0x${'b2'.repeat(32)}` as Hex;
const NULLIFIER_C = `0x${'c3'.repeat(32)}` as Hex;
const NULLIFIER_REVERTS = `0x${'d4'.repeat(32)}` as Hex;
const IDLE = {
  refundPending: 0,
  refundPendingOldestAgeSeconds: 0,
};

let broadcasterA: AztecAddress;

beforeAll(async () => {
  broadcasterA = await AztecAddress.random();
});

type FakeTx = { operations: BroadcastL1Operation[] };
type Reads = Record<Hex, boolean | Error>;
type FakeLog = { txHash: TxHash; blockNumber: number; blockTimestamp: bigint };

describe('updateTrackedOperations', () => {
  it('opens a row per refund broadcast and ignores other operations', async () => {
    const first = broadcast(103, NOW - 600, [refundOf(PORTAL, [NULLIFIER_A]), sweepOf(SIPA)]);
    const second = broadcast(105, NOW - 60, [refundOf(PORTAL, [NULLIFIER_B])]);
    const node = fakeNode({ logs: [first.log, second.log], txs: { [first.hash]: first.tx, [second.hash]: second.tx } });
    const store = memoryStore();

    const { failures } = await run({ node, store, spent: {} });

    expect(failures).toEqual([]);
    expect(store.state.rows).toEqual([
      {
        label: 'v1',
        kind: 'refund',
        target: PORTAL,
        calldata: refundCalldata([NULLIFIER_A]),
        nullifiers: [NULLIFIER_A],
        simulation: 'runs',
        l2TxHash: first.hash,
        broadcastAt: NOW - 600,
        firstSeen: NOW,
      },
      {
        label: 'v1',
        kind: 'refund',
        target: PORTAL,
        calldata: refundCalldata([NULLIFIER_B]),
        nullifiers: [NULLIFIER_B],
        simulation: 'runs',
        l2TxHash: second.hash,
        broadcastAt: NOW - 60,
        firstSeen: NOW,
      },
    ]);
    expect(store.state.cursorByBroadcaster).toEqual({ [broadcasterA.toString()]: PROVEN });
    expect(store.state.processedTxs).toEqual({ [processed(first.hash)]: 103, [processed(second.hash)]: 105 });
  });

  it('seeds a new state from the lookback below the proven tip', async () => {
    const inside = broadcast(PROVEN - 20, NOW - 600, [refundOf(PORTAL, [NULLIFIER_A])]);
    const outside = broadcast(PROVEN - 21, NOW - 700, [refundOf(PORTAL, [NULLIFIER_B])]);
    const node = fakeNode({
      logs: [outside.log, inside.log],
      txs: { [inside.hash]: inside.tx, [outside.hash]: outside.tx },
    });
    const store = memoryStore();

    await run({ node, store, spent: {}, config: { ...CONFIG, lookbackBlocks: 21 } });

    expect(store.state.rows.map(r => r.l2TxHash)).toEqual([inside.hash]);
    expect(store.state.cursorByBroadcaster).toEqual({ [broadcasterA.toString()]: PROVEN });
  });

  it('drops a row whose nullifier read fails for longer than the row TTL', async () => {
    const failure = new Error('nullifier read failed');
    const store = memoryStore({
      rows: [
        { ...refundRow([NULLIFIER_A]), failingSince: NOW - CONFIG.rowTtlSeconds - 1 },
        { ...refundRow([NULLIFIER_B]), failingSince: NOW - 60 },
        { ...refundRow([NULLIFIER_C]), failingSince: NOW - CONFIG.rowTtlSeconds - 1 },
      ],
    });

    const { failures } = await run({
      node: fakeNode({ logs: [], txs: {} }),
      store,
      spent: { [NULLIFIER_A]: failure, [NULLIFIER_B]: failure },
    });

    expect(failures).toEqual([
      { label: 'v1', error: failure },
      { label: 'v1', error: failure },
    ]);
    expect(store.state.rows.map(r => [r.nullifiers, r.failingSince])).toEqual([
      [[NULLIFIER_B], NOW - 60],
      [[NULLIFIER_C], undefined],
    ]);
  });

  it('keeps a row whose nullifier read fails and reports the label', async () => {
    const failure = new Error('nullifier read failed');
    const store = memoryStore({ rows: [{ ...refundRow([NULLIFIER_A]), simulation: 'runs' }] });

    const { value: stats, failures } = await run({
      node: fakeNode({ logs: [], txs: {} }),
      store,
      spent: { [NULLIFIER_A]: failure },
    });

    expect(failures).toEqual([{ label: 'v1', error: failure }]);
    expect(stats.get('v1')).toEqual({ refundPending: 1, refundPendingOldestAgeSeconds: 5_000 });
    expect(store.state.rows.map(r => r.failingSince)).toEqual([NOW]);
  });

  it('skips an operation that fails in tracking, and marks the tx processed', async () => {
    const junk = {
      ...refundOf(PORTAL, [NULLIFIER_A]),
      target: {
        toString: () => {
          throw new Error('junk');
        },
      },
    } as unknown as BroadcastL1Operation;
    const first = broadcast(103, NOW - 600, [junk, refundOf(PORTAL, [NULLIFIER_B])]);
    const node = fakeNode({ logs: [first.log], txs: { [first.hash]: first.tx } });
    const store = memoryStore();

    const { failures } = await run({ node, store, spent: {} });

    expect(failures).toEqual([]);
    expect(store.state.rows.map(r => r.nullifiers)).toEqual([[NULLIFIER_B]]);
    expect(store.state.processedTxs).toEqual({ [processed(first.hash)]: 103 });
  });

  it('stops the scan at the scan deadline and saves the progress', async () => {
    const deadline = { expired: false, stopScan: false };
    const first = broadcast(93, NOW - 600, [refundOf(PORTAL, [NULLIFIER_A])]);
    const second = broadcast(95, NOW - 60, [refundOf(PORTAL, [NULLIFIER_B])]);
    const node = fakeNode({ logs: [first.log, second.log], txs: { [first.hash]: first.tx, [second.hash]: second.tx } });
    const store = memoryStore();

    await run({
      node,
      store,
      spent: {},
      deadline,
      config: { ...CONFIG, lookbackBlocks: 10 },
      extract: tx => {
        deadline.stopScan = true;
        return Promise.resolve((tx as unknown as FakeTx).operations);
      },
    });

    expect(store.state.rows.map(r => r.l2TxHash)).toEqual([first.hash]);
    expect(store.state.processedTxs).toEqual({});
    expect(store.state.cursorByBroadcaster).toEqual({ [broadcasterA.toString()]: 94 });
  });

  it('drops the rows of a removed label and the cursor of a removed broadcaster', async () => {
    const removed = AztecAddress.fromBigIntUnsafe(1n).toString();
    const store = memoryStore({
      cursorByBroadcaster: { [removed]: 50 },
      processedTxs: { [`${removed}:0x01`]: 120, '0x02': 120, '0x03': 90 },
      rows: [{ ...refundRow([NULLIFIER_A]), label: 'gone' }, refundRow([NULLIFIER_B])],
    });

    await run({ node: fakeNode({ logs: [], txs: {} }), store, spent: {} });

    expect(store.state.rows.map(r => r.nullifiers)).toEqual([[NULLIFIER_B]]);
    expect(store.state.cursorByBroadcaster).toEqual({ [broadcasterA.toString()]: PROVEN });
    expect(store.state.processedTxs).toEqual({ '0x02': 120 });
  });

  it('does not save the state after the check deadline passes', async () => {
    const store = memoryStore({ rows: [{ ...refundRow([NULLIFIER_A]), firstSeen: NOW - CONFIG.rowTtlSeconds - 1 }] });

    await expect(
      run({ node: fakeNode({ logs: [], txs: {} }), store, spent: {}, deadline: { expired: true, stopScan: false } }),
    ).rejects.toThrow('check deadline passed before save');

    expect(store.state.rows.map(r => r.nullifiers)).toEqual([[NULLIFIER_A]]);
  });

  it('counts a broadcast refund that would run as pending, and drops it once any nullifier is spent', async () => {
    const refund = broadcast(103, NOW - 4_000, [refundOf(PORTAL, [NULLIFIER_A, NULLIFIER_B])]);
    const node = fakeNode({ logs: [refund.log], txs: { [refund.hash]: refund.tx } });
    const store = memoryStore();

    const first = await run({ node, store, spent: {} });

    expect(first.failures).toEqual([]);
    expect(first.value.get('v1')).toEqual({ refundPending: 1, refundPendingOldestAgeSeconds: 4_000 });
    expect(store.state.rows).toEqual([
      expect.objectContaining({
        label: 'v1',
        kind: 'refund',
        target: PORTAL,
        nullifiers: [NULLIFIER_A, NULLIFIER_B],
        calldata: refundCalldata([NULLIFIER_A, NULLIFIER_B]),
        simulation: 'runs',
      }),
    ]);

    const second = await run({ node, store, spent: { [NULLIFIER_B]: true } });

    expect(second.value.get('v1')).toEqual(IDLE);
    expect(store.state.rows).toEqual([]);
    expect(second.client.calls).toEqual([]);
  });

  it('tracks a single-deposit refund of a portal from before batched refunds by its nullifier', async () => {
    const refund = broadcast(103, NOW - 4_000, [legacyRefundOf(PORTAL, NULLIFIER_A)]);
    const node = fakeNode({ logs: [refund.log], txs: { [refund.hash]: refund.tx } });
    const store = memoryStore();

    const first = await run({ node, store, spent: {} });

    expect(first.value.get('v1')).toEqual({ refundPending: 1, refundPendingOldestAgeSeconds: 4_000 });
    expect(store.state.rows).toEqual([
      expect.objectContaining({
        kind: 'refund',
        target: PORTAL,
        nullifiers: [NULLIFIER_A],
        calldata: legacyRefundCalldata(NULLIFIER_A),
      }),
    ]);

    await run({ node, store, spent: { [NULLIFIER_A]: true } });

    expect(store.state.rows).toEqual([]);
  });

  it('does not simulate again a single-deposit refund of an older portal that reverts with a bad proof', async () => {
    const error = 'OxidePortal__InvalidFrozenDepositRefundProof';
    const store = memoryStore({
      rows: [{ ...refundRow([NULLIFIER_A]), calldata: legacyRefundCalldata(NULLIFIER_A) }],
    });
    const node = fakeNode({ logs: [], txs: {} });
    const simulations = {
      [NULLIFIER_A]: new RawContractError({
        data: encodeErrorResult({ abi: LegacyFrozenDepositRefundAbi, errorName: error }),
      }),
    };

    const first = await run({ node, store, spent: {}, simulations });
    const second = await run({ node, store, spent: {}, simulations });

    expect(first.client.calls).toHaveLength(1);
    expect(second.client.calls).toEqual([]);
    expect(store.state.rows.map(r => r.simulation)).toEqual([error]);
  });

  it('drops a refund whose simulation reverts because a nullifier is already spent', async () => {
    const store = memoryStore({ rows: [refundRow([NULLIFIER_A])] });

    const { value: stats } = await run({
      node: fakeNode({ logs: [], txs: {} }),
      store,
      spent: {},
      simulations: { [NULLIFIER_A]: portalRevert('OxidePortal__RefundNullifierAlreadySpent', [NULLIFIER_A]) },
    });

    expect(stats.get('v1')).toEqual(IDLE);
    expect(store.state.rows).toEqual([]);
  });

  it('keeps a refund that reverts for another reason without counting it, until the row TTL', async () => {
    const store = memoryStore({
      rows: [refundRow([NULLIFIER_A]), { ...refundRow([NULLIFIER_B]), firstSeen: NOW - CONFIG.rowTtlSeconds - 1 }],
    });

    const { value: stats, client } = await run({
      node: fakeNode({ logs: [], txs: {} }),
      store,
      spent: {},
      simulations: {
        [NULLIFIER_A]: portalRevert('OxidePortal__InvalidWithdrawalExecutor'),
        [NULLIFIER_B]: portalRevert('OxidePortal__InvalidWithdrawalExecutor'),
      },
    });

    expect(stats.get('v1')).toEqual(IDLE);
    expect(store.state.rows.map(r => [r.nullifiers, r.simulation])).toEqual([
      [[NULLIFIER_A], 'OxidePortal__InvalidWithdrawalExecutor'],
    ]);
    expect(client.calls).toEqual([
      { account: SENDER, to: PORTAL, data: refundCalldata([NULLIFIER_A]) },
      { account: SENDER, to: PORTAL, data: refundCalldata([NULLIFIER_B]) },
    ]);
  });

  it('keeps a refund whose simulation fails without a revert and reports the label', async () => {
    const failure = new Error('rpc down');
    const store = memoryStore({ rows: [{ ...refundRow([NULLIFIER_A]), simulation: 'runs' }] });

    const { value: stats, failures } = await run({
      node: fakeNode({ logs: [], txs: {} }),
      store,
      spent: {},
      simulations: { [NULLIFIER_A]: failure },
    });

    expect(failures).toEqual([{ label: 'v1', error: failure }]);
    expect(stats.get('v1')).toEqual({ refundPending: 1, refundPendingOldestAgeSeconds: 5_000 });
    expect(store.state.rows[0].failingSince).toBe(NOW);
  });

  it('labels a refund with the entry of its target portal, across all manifest entries', async () => {
    const refund = broadcast(103, NOW - 4_000, [
      refundOf(OLD_PORTAL, [NULLIFIER_A]),
      refundOf('0x0000000000000000000000000000000000000999', [NULLIFIER_B]),
    ]);
    const node = fakeNode({ logs: [refund.log], txs: { [refund.hash]: refund.tx } });
    const store = memoryStore();
    const manifest = [entry({ l2Broadcaster: broadcasterA.toString() }), entry({ label: 'v0', portal: OLD_PORTAL })];

    const { value: stats } = await run({ node, store, spent: {}, manifest });

    expect(store.state.rows.map(r => [r.label, r.target])).toEqual([['v0', OLD_PORTAL]]);
    expect(stats.get('v0')).toEqual({ refundPending: 1, refundPendingOldestAgeSeconds: 4_000 });
    expect(stats.get('v1')).toEqual(IDLE);
  });

  it('labels a refund through a migration subsidy with the destination entry, and reads its source portal', async () => {
    const subsidy = '0x0000000000000000000000000000000000000301' as Address;
    const refund = broadcast(103, NOW - 4_000, [refundOf(subsidy, [NULLIFIER_A])]);
    const node = fakeNode({ logs: [refund.log], txs: { [refund.hash]: refund.tx } });
    const store = memoryStore();
    const manifest = [
      entry({
        l2Broadcaster: broadcasterA.toString(),
        bridgeId: 'brg-v1',
        features: {
          'fea-mig': {
            project: 'migration',
            bridges: { destination: 'brg-v1' },
            contracts: { migrationExecutor: MIGRATION_EXECUTOR, migrationExecutorSubsidy: subsidy },
            variables: { sourcePortal: OLD_PORTAL, payoutToken: TOKEN },
          },
        },
      }),
    ];

    const { value: stats } = await run({ node, store, spent: {}, manifest });

    expect(store.state.rows.map(r => [r.label, r.target])).toEqual([['v1', OLD_PORTAL]]);
    expect(stats.get('v1')).toEqual({ refundPending: 1, refundPendingOldestAgeSeconds: 4_000 });
  });

  it('counts a fresh refund as pending, and simulates it again only after the resimulate interval', async () => {
    const store = memoryStore({ rows: [{ ...refundRow([NULLIFIER_A]), broadcastAt: NOW - 60 }] });
    const node = fakeNode({ logs: [], txs: {} });

    const first = await run({ node, store, spent: {} });
    const second = await run({ node, store, spent: {} });

    expect(first.client.calls).toHaveLength(1);
    expect(second.client.calls).toEqual([]);
    expect(second.value.get('v1')).toEqual({ refundPending: 1, refundPendingOldestAgeSeconds: 60 });
    expect(store.state.rows.map(r => r.simulation)).toEqual(['runs']);
  });

  it('does not simulate again a refund that reverts with a bad proof, and drops it once a nullifier is spent', async () => {
    const error = 'OxidePortal__InvalidFrozenNotesRefundProof';
    const store = memoryStore({ rows: [refundRow([NULLIFIER_A])] });
    const node = fakeNode({ logs: [], txs: {} });
    const simulations = { [NULLIFIER_A]: portalRevert(error) };

    const first = await run({ node, store, spent: {}, simulations });
    const second = await run({ node, store, spent: {}, simulations });

    expect(first.client.calls).toHaveLength(1);
    expect(second.client.calls).toEqual([]);
    expect(second.value.get('v1')).toEqual(IDLE);
    expect(store.state.rows.map(r => r.simulation)).toEqual([error]);

    await run({ node, store, spent: { [NULLIFIER_A]: true } });

    expect(store.state.rows).toEqual([]);
  });

  it('simulates again a refund that reverts because the portal is not frozen, and counts it once it runs', async () => {
    const store = memoryStore({ rows: [refundRow([NULLIFIER_A])] });
    const node = fakeNode({ logs: [], txs: {} });
    const simulations = { [NULLIFIER_A]: portalRevert('OxidePortal__NotFrozen') };

    const first = await run({ node, store, spent: {}, simulations });
    const second = await run({ node, store, spent: {} });

    expect(first.value.get('v1')).toEqual(IDLE);
    expect(second.client.calls).toHaveLength(1);
    expect(second.value.get('v1')).toEqual({ refundPending: 1, refundPendingOldestAgeSeconds: 5_000 });
    expect(store.state.rows.map(r => r.simulation)).toEqual(['runs']);
  });

  it.each(['OxidePortal__UnregisteredTEE', 'Caps__TxLimitSurpassed', 'Caps__GlobalLimitSurpassed'])(
    'counts a refund that reverts with %s as pending, and simulates it again',
    async error => {
      const store = memoryStore({ rows: [refundRow([NULLIFIER_A])] });
      const node = fakeNode({ logs: [], txs: {} });
      const simulations = { [NULLIFIER_A]: portalRevert(error) };

      const first = await run({ node, store, spent: {}, simulations });
      const second = await run({ node, store, spent: {}, simulations });

      expect(first.value.get('v1')).toEqual({ refundPending: 1, refundPendingOldestAgeSeconds: 5_000 });
      expect(second.client.calls).toHaveLength(1);
      expect(store.state.rows.map(r => r.simulation)).toEqual([error]);
    },
  );

  it('keeps a corrected refund for the same nullifiers as a new refund', async () => {
    const store = memoryStore({
      rows: [{ ...refundRow([NULLIFIER_A]), simulation: 'OxidePortal__InvalidWithdrawalExecutor' }],
    });
    const corrected = broadcast(103, NOW - 4_000, [refundOf(PORTAL, [NULLIFIER_A], 2n)]);
    const node = fakeNode({ logs: [corrected.log], txs: { [corrected.hash]: corrected.tx } });

    const { value: stats } = await run({ node, store, spent: {} });

    expect(store.state.rows.map(r => r.calldata)).toEqual([
      refundCalldata([NULLIFIER_A]),
      refundCalldata([NULLIFIER_A], 2n),
    ]);
    expect(stats.get('v1')).toEqual({ refundPending: 2, refundPendingOldestAgeSeconds: 5_000 });
  });

  it('caps the refund rows of a label after it drops done and reverting refunds, then drops the newest', async () => {
    const full = Array.from({ length: 100 }, (_, index) =>
      refundRow([index === 0 ? NULLIFIER_REVERTS : nonceOf(index + 1)]),
    );
    const scans = [NULLIFIER_A, NULLIFIER_B, NULLIFIER_C].map((nullifier, index) =>
      broadcast(103 + index, NOW - 600, [refundOf(PORTAL, [nullifier])]),
    );
    const node = fakeNode({
      logs: scans.map(scan => scan.log),
      txs: Object.fromEntries(scans.map(scan => [scan.hash, scan.tx])),
    });
    const store = memoryStore({ rows: full });

    await run({
      node,
      store,
      spent: { [nonceOf(2)]: true },
      simulations: { [NULLIFIER_REVERTS]: portalRevert('OxidePortal__NotFrozen') },
    });

    const kept = store.state.rows.map(r => r.nullifiers[0]);
    expect(kept).toHaveLength(100);
    expect(kept).toEqual(expect.arrayContaining([NULLIFIER_A, NULLIFIER_B]));
    expect(kept).not.toEqual(expect.arrayContaining([NULLIFIER_C]));
    expect(kept).not.toEqual(expect.arrayContaining([NULLIFIER_REVERTS]));
  });

  it('simulates new refunds, counts the one that runs, and keeps it over junk when it caps the rows', async () => {
    const junk = Array.from({ length: 100 }, (_, index) => ({
      ...refundRow([nonceOf(index + 1)]),
      calldata: refundCalldata([NULLIFIER_REVERTS]),
      broadcastAt: NOW - 1_200 - index,
      firstSeen: NOW - 1_200 - index,
    }));
    const refund = broadcast(103, NOW - 600, [refundOf(PORTAL, [NULLIFIER_A])]);
    const node = fakeNode({ logs: [refund.log], txs: { [refund.hash]: refund.tx } });
    const store = memoryStore({ rows: junk });

    const { client, value: stats } = await run({
      node,
      store,
      spent: {},
      simulations: { [NULLIFIER_REVERTS]: portalRevert('OxidePortal__InvalidWithdrawalExecutor') },
    });

    const kept = store.state.rows.map(r => r.nullifiers[0]);
    expect(client.calls).toHaveLength(101);
    expect(stats.get('v1')).toEqual({ refundPending: 1, refundPendingOldestAgeSeconds: 600 });
    expect(kept).toHaveLength(100);
    expect(kept).toContain(NULLIFIER_A);
    expect(kept).not.toContain(nonceOf(1));
  });
});

async function run(args: {
  node: ReturnType<typeof fakeNode>;
  store: ReturnType<typeof memoryStore>;
  spent: Reads;
  simulations?: Record<Hex, Error>;
  config?: typeof CONFIG;
  deadline?: Deadline;
  manifest?: Record<string, unknown>[];
  extract?: (tx: unknown) => Promise<BroadcastL1Operation[]>;
}) {
  const client = fakeClient(args.spent, args.simulations ?? {});
  const result = await updateTrackedOperations({
    client: client as unknown as PublicClient,
    manifest: manifestOf(args.manifest ?? [entry({ l2Broadcaster: broadcasterA.toString() })]),
    nodes: new Map([['v1', args.node]]),
    store: args.store,
    config: args.config ?? CONFIG,
    nowSeconds: NOW,
    extractOperations: args.extract ?? (tx => Promise.resolve((tx as unknown as FakeTx).operations)),
    deadline: args.deadline,
  });
  return { ...result, client };
}

function processed(l2TxHash: string): string {
  return `${broadcasterA}:${l2TxHash}`;
}

function nonceOf(nonce: number): Hex {
  return `0x${nonce.toString(16).padStart(64, '0')}`;
}

function sweepOf(sipa: Address): BroadcastL1Operation {
  return buildSipaSweepOperation({
    sipa,
    sweepArgs: { token: TOKEN, relayer: EXECUTOR, intentData: '0x', proofs: '0x' },
    payoutToken: TOKEN,
    condition: L1OperationCondition.balance(EthAddress.fromString(TOKEN), EthAddress.fromString(sipa)),
  });
}

function refundCalldata(nullifiers: Hex[], amount = 1n): Hex {
  return encodeFunctionData({
    abi: OxidePortalAbi,
    functionName: 'refundFrozenNotes',
    args: [
      {
        executor: EXECUTOR,
        userPayload: '0x',
        relayerPayload: '0x',
        amount,
        nullifiers,
        proof: '0x',
        teeSignature: '0x',
      },
    ],
  });
}

function refundOf(portal: Address, nullifiers: Hex[], amount = 1n): BroadcastL1Operation {
  return {
    target: EthAddress.fromString(portal),
    payoutToken: EthAddress.fromString(TOKEN),
    calldata: Buffer.from(refundCalldata(nullifiers, amount).slice(2), 'hex'),
    condition: L1OperationCondition.immediate(),
  };
}

function legacyRefundCalldata(siloedNullifier: Hex): Hex {
  return encodeFunctionData({
    abi: LegacyFrozenDepositRefundAbi,
    functionName: 'refundFrozenDeposit',
    args: [
      {
        executor: EXECUTOR,
        userPayload: '0x',
        relayerPayload: '0x',
        amount: 1n,
        siloedNullifier,
        proof: '0x',
        teeSignature: '0x',
      },
    ],
  });
}

function legacyRefundOf(portal: Address, siloedNullifier: Hex): BroadcastL1Operation {
  return {
    target: EthAddress.fromString(portal),
    payoutToken: EthAddress.fromString(TOKEN),
    calldata: Buffer.from(legacyRefundCalldata(siloedNullifier).slice(2), 'hex'),
    condition: L1OperationCondition.immediate(),
  };
}

function refundRow(nullifiers: Hex[]): TrackedOperationRow {
  return {
    label: 'v1',
    kind: 'refund',
    target: PORTAL,
    calldata: refundCalldata(nullifiers),
    nullifiers,
    l2TxHash: TxHash.random().toString(),
    broadcastAt: NOW - 5_000,
    firstSeen: NOW - 5_000,
  };
}

function portalRevert(errorName: string, args: Hex[] = []): Error {
  return new RawContractError({
    data: encodeErrorResult({ abi: OxidePortalAbi, errorName, args } as Parameters<typeof encodeErrorResult>[0]),
  });
}

function broadcast(blockNumber: number, timestamp: number, operations: BroadcastL1Operation[]) {
  const txHash = TxHash.random();
  return {
    hash: txHash.toString(),
    tx: { operations },
    log: { txHash, blockNumber, blockTimestamp: BigInt(timestamp) },
  };
}

function fakeNode(args: { logs: FakeLog[]; txs: Record<string, FakeTx> }) {
  const node = {
    getBlockData: (tag: 'proposed' | 'proven') => Promise.resolve(blockData(tag === 'proposed' ? HEAD : PROVEN)),
    getPublicLogsByTags: (query: { fromBlock: number; toBlock: number }) =>
      Promise.resolve([args.logs.filter(log => log.blockNumber >= query.fromBlock && log.blockNumber < query.toBlock)]),
    getTxByHash: (txHash: TxHash) => Promise.resolve(args.txs[txHash.toString()]),
  };
  return node as typeof node & ObserverNode;
}

type ContractCall = { functionName: string; args: readonly [Hex] };

function fakeClient(spent: Reads, simulations: Record<Hex, Error>) {
  const calls: { account: unknown; to: Address; data: Hex }[] = [];
  return {
    calls,
    multicall: (call: { contracts: ContractCall[]; multicallAddress: Address }) => {
      expect(call.multicallAddress).toBe(MULTICALL3_ADDRESS);
      return Promise.resolve(
        call.contracts.map(({ functionName, args: [nullifier] }) => {
          expect(functionName).toBe('$isRefundNullifierSpent');
          const read = spent[nullifier] ?? false;
          return read instanceof Error ? { status: 'failure', error: read } : { status: 'success', result: read };
        }),
      );
    },
    estimateGas: (call: { account: unknown; to: Address; data: Hex }) => {
      calls.push(call);
      const outcome = Object.entries(simulations).find(([nullifier]) => call.data.includes(nullifier.slice(2)));
      return outcome === undefined ? Promise.resolve(GAS) : Promise.reject(outcome[1]);
    },
  };
}

function memoryStore(initial: Partial<TrackedOperationState> = {}) {
  const store = {
    state: { ...emptyTrackedOperationState(), ...initial } as TrackedOperationState,
    load: () => Promise.resolve(structuredClone(store.state)),
    save: (state: TrackedOperationState) => {
      store.state = structuredClone(state);
      return Promise.resolve();
    },
  };
  return store as typeof store & TrackedOperationStore;
}
