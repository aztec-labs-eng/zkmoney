import { describe, expect, it } from 'vitest';
import type { Address, Hex, PublicClient } from 'viem';

import type { Deadline } from './checks.js';
import { type LedgerState, type RelayLedger, updateRelayRequests } from './relay_requests.js';
import {
  APP,
  AZTEC,
  CHAIN_ID,
  EXECUTOR,
  FakeRelayL1,
  FakeRelayNode,
  type FakeVaultLog,
  LEDGER,
  OPEN,
  OTHER_APP,
  PROVER,
  RELAYER,
  VAULT,
  requestIdOf,
  requestParams,
  requestTx,
} from './test_fixtures.js';

const RELAY: RelayLedger = { ledger: LEDGER, vault: VAULT, executor: EXECUTOR, apps: [APP] };
const NOW = 2_130;
const OTHER = '0x0000000000000000000000000000000000000999' as Address;

interface Fixture {
  node: FakeRelayNode;
  l1: FakeRelayL1;
  state: Record<string, LedgerState>;
}

/** An L2 chain proven up to block 10, and an L1 chain finalized at block 100 at time 2,000. */
function fixture(): Fixture {
  return { node: new FakeRelayNode(10, 1_990), l1: new FakeRelayL1(), state: {} };
}

async function run(test: Fixture, deadline: Deadline = OPEN) {
  const stats = await updateRelayRequests({
    client: test.l1.asClient<PublicClient>(),
    node: test.node.asNode(),
    relay: RELAY,
    chainId: CHAIN_ID,
    state: test.state,
    finalized: test.l1.finalized,
    latest: test.l1.latest,
    nowSeconds: NOW,
    deadline,
  });
  return stats.get(APP)!;
}

function appRequest(overrides: Parameters<typeof requestParams>[0] = {}) {
  return { app: APP, params: requestParams(overrides) };
}

/** A request in block 11 at time 2,060, which the first run reads and the node proves afterwards. */
async function provenRequest(test: Fixture, overrides: Parameters<typeof requestParams>[0] = {}): Promise<Hex> {
  const request = appRequest(overrides);
  test.node.addBlock(2_060, requestTx([request]));
  await run(test);
  test.node.proven = 11;
  return requestIdOf(request);
}

/** Finalizes L1 up to `number`. The latest block stays ten blocks and 120 seconds ahead. */
function finalize(l1: FakeRelayL1, number: bigint, timestamp: bigint): void {
  l1.finalized = { number, timestamp };
  l1.latest = { number: number + 10n, timestamp: timestamp + 120n };
}

function vaultLog(
  eventName: FakeVaultLog['eventName'],
  requestId: Hex,
  blockNumber: bigint,
  args: Record<string, unknown>,
): FakeVaultLog {
  return { eventName, args: { requestId, ...args }, blockNumber, logIndex: eventName === 'LatencyTipPaid' ? 0 : 1 };
}

describe('updateRelayRequests', () => {
  it('follows the requests above the proven tip of its first run', async () => {
    const test = fixture();
    test.node.blocks[0].txs.push(requestTx([appRequest()]));
    test.node.addBlock(2_060, requestTx([appRequest(), appRequest()]));

    expect(await run(test)).toEqual({
      requested: 0,
      run: 0,
      claimed: 0,
      expired: 0,
      refunded: 0,
      pending: 2,
      pendingOldestAgeSeconds: 70,
      unrefunded: 0,
      locked: 4,
      cost: 0,
    });
  });

  it('counts a request once, when its block is proven', async () => {
    const test = fixture();
    await provenRequest(test);

    expect(await run(test)).toMatchObject({ requested: 1, pending: 1 });
    expect(await run(test)).toMatchObject({ requested: 1, pending: 1 });
  });

  it('reports the age of the oldest pending request that needs no proof to run', async () => {
    const test = fixture();
    test.node.addBlock(2_060, requestTx([appRequest({ preconditionMessage: `0x${'11'.repeat(31)}` })]));
    test.node.addBlock(2_072, requestTx([appRequest()]));
    test.node.addBlock(2_084, requestTx([appRequest()]));

    expect(await run(test)).toMatchObject({ pending: 3, pendingOldestAgeSeconds: NOW - 2_072 });
  });

  it('continues above its cursor from a state that was stored as JSON', async () => {
    const test = fixture();
    await provenRequest(test);
    await run(test);
    test.state = JSON.parse(JSON.stringify(test.state)) as Record<string, LedgerState>;
    test.node.addBlock(2_072, requestTx([appRequest()]));

    expect(await run(test)).toMatchObject({ requested: 1, pending: 2, locked: 4 });
    expect(test.node.logQueries.at(-1)).toEqual({ fromBlock: 12, toBlock: 13 });
  });

  it('reads every tx of a range that holds more request events than one page of the node', async () => {
    const test = fixture();
    test.node.addBlock(2_060, ...Array.from({ length: 25 }, () => requestTx([appRequest()])));

    expect(await run(test)).toMatchObject({ pending: 25, locked: 50 });
  });

  it.each([
    ['of another app', () => requestTx([{ app: OTHER_APP, params: requestParams() }])],
    ['whose tx did not send its message', () => requestTx([appRequest()], { messages: [] })],
  ])('ignores a request %s', async (_name, tx) => {
    const test = fixture();
    test.node.addBlock(2_060, tx());

    expect(await run(test)).toMatchObject({ pending: 0, locked: 0 });
    test.node.proven = 11;
    expect(await run(test)).toMatchObject({ requested: 0, pending: 0 });
  });

  it('stops counting a request as pending once the latest L1 block holds its receipt, and counts the run once that block is finalized', async () => {
    const test = fixture();
    const id = await provenRequest(test);
    test.l1.receiptBlocks.set(id, 105n);

    expect(await run(test)).toMatchObject({ requested: 1, run: 0, pending: 0, unrefunded: 0, locked: 2 });
    finalize(test.l1, 105n, 2_060n);
    expect(await run(test)).toMatchObject({ run: 1, pending: 0, locked: 2 });
    expect(await run(test)).toMatchObject({ run: 1 });
  });

  it('counts a claim and its payment, and stops following the request', async () => {
    const test = fixture();
    const id = await provenRequest(test);
    test.l1.receiptBlocks.set(id, 101n);
    test.l1.vaultLogs.push(vaultLog('Claimed', id, 103n, { relayer: RELAYER, payment: (3n * AZTEC) / 2n }));
    finalize(test.l1, 105n, 2_060n);

    expect(await run(test)).toMatchObject({ requested: 1, run: 1, claimed: 1, pending: 0, locked: 0, cost: 1.5 });
    expect(await run(test)).toMatchObject({ run: 1, claimed: 1, cost: 1.5 });
  });

  it.each([
    ['a claim adds a latency tip that a prover earned', 'Claimed', PROVER, (3n * AZTEC) / 2n, 1.75],
    ['a claim includes a latency tip that its relayer earned', 'Claimed', RELAYER, (7n * AZTEC) / 4n, 1.75],
    ['a refund costs the latency tip that a prover earned', 'Refunded', PROVER, 2n * AZTEC, 0.25],
  ] as const)('%s', async (_name, eventName, prover, amount, cost) => {
    const test = fixture();
    const id = await provenRequest(test, { latencyTip: AZTEC / 4n, latencyDeadline: 2_070n, deadline: 2_080n });
    test.l1.receiptBlocks.set(id, 101n);
    test.l1.vaultLogs.push(
      vaultLog(eventName, id, 103n, eventName === 'Claimed' ? { relayer: RELAYER, payment: amount } : { amount }),
      vaultLog('LatencyTipPaid', id, 103n, { prover, amount: AZTEC / 4n }),
    );
    finalize(test.l1, 105n, 2_060n);

    expect(await run(test)).toMatchObject({ run: 1, locked: 0, cost });
  });

  it('reports a request whose deadline passed without a receipt, counts it once L1 finalizes that, and drops it at its refund', async () => {
    const test = fixture();
    const id = await provenRequest(test, { deadline: 2_100n });

    expect(await run(test)).toMatchObject({ requested: 1, expired: 0, pending: 0, unrefunded: 1, locked: 2 });
    finalize(test.l1, 105n, 2_190n);
    expect(await run(test)).toMatchObject({ expired: 1, unrefunded: 1, locked: 2 });
    expect(await run(test)).toMatchObject({ expired: 1, unrefunded: 1 });

    test.l1.vaultLogs.push(vaultLog('Refunded', id, 107n, { amount: 2n * AZTEC }));
    test.node.addBlock(2_300);
    finalize(test.l1, 110n, 2_290n);
    expect(await run(test)).toMatchObject({ run: 0, expired: 1, refunded: 1, unrefunded: 0, locked: 0, cost: 0 });
  });

  it('counts a request as expired when its refund lands before the next run', async () => {
    const test = fixture();
    const id = await provenRequest(test, { deadline: 2_100n });
    test.l1.vaultLogs.push(vaultLog('Refunded', id, 104n, { amount: 2n * AZTEC }));
    test.node.addBlock(2_200);
    finalize(test.l1, 105n, 2_190n);

    expect(await run(test)).toMatchObject({ requested: 1, expired: 1, refunded: 1, unrefunded: 0, locked: 0 });
  });

  it('counts a request with a receipt as run after its deadline passed', async () => {
    const test = fixture();
    const id = await provenRequest(test, { deadline: 2_100n });
    test.l1.receiptBlocks.set(id, 104n);
    finalize(test.l1, 105n, 2_190n);

    expect(await run(test)).toMatchObject({ run: 1, expired: 0, unrefunded: 0 });
  });

  it('drops a request whose block was replaced, and follows its tx again in another block', async () => {
    const test = fixture();
    const tx = requestTx([appRequest()]);
    test.node.addBlock(2_060, tx);
    expect(await run(test)).toMatchObject({ pending: 1, locked: 2 });

    test.node.dropFrom(11);
    test.node.addBlock(2_072);
    expect(await run(test)).toMatchObject({ pending: 0, locked: 0 });

    test.node.addBlock(2_084, tx);
    test.node.proven = 12;
    expect(await run(test)).toMatchObject({ requested: 1, pending: 1, pendingOldestAgeSeconds: NOW - 2_084 });
  });

  it.each([
    ['does not hold its payload', { held: false }],
    ['reports it outside a block', { mined: false }],
  ])('reads an unproven tx again in the next run while the node %s', async (_name, fault) => {
    const test = fixture();
    const tx = requestTx([appRequest()], fault);
    test.node.addBlock(2_060, tx);
    expect(await run(test)).toMatchObject({ pending: 0 });

    Object.assign(tx, { held: true, mined: true });
    expect(await run(test)).toMatchObject({ pending: 1 });
  });

  it('passes a proven tx whose payload the node dropped, without its requests', async () => {
    const test = fixture();
    await run(test);
    const tx = requestTx([appRequest()], { held: false });
    test.node.addBlock(2_060, tx);
    test.node.proven = 11;
    expect(await run(test)).toMatchObject({ requested: 0, pending: 0 });

    tx.held = true;
    test.node.addBlock(2_072);
    expect(await run(test)).toMatchObject({ requested: 0, pending: 0 });
    expect(test.node.logQueries.at(-1)).toEqual({ fromBlock: 12, toBlock: 13 });
  });

  it('fails while the node reports a tx outside its proven block', async () => {
    const test = fixture();
    await run(test);
    const tx = requestTx([appRequest()], { mined: false });
    test.node.addBlock(2_060, tx);
    test.node.proven = 11;

    await expect(run(test)).rejects.toThrow(`the node does not report tx ${tx.hash.toString()} in its proven block 11`);
    tx.mined = true;
    expect(await run(test)).toMatchObject({ requested: 1, pending: 1 });
  });

  it('stops reading txs at the scan deadline, and the next run continues from the first unread block', async () => {
    const test = fixture();
    await run(test);
    test.node.addBlock(2_060, requestTx([appRequest()]));
    test.node.addBlock(2_072, requestTx([appRequest()]));
    test.node.proven = 12;
    let checks = 0;
    const afterOneTx: Deadline = {
      expired: false,
      get stopScan() {
        checks += 1;
        return checks > 1;
      },
    };

    expect(await run(test, afterOneTx)).toMatchObject({ requested: 1, pending: 1 });
    expect(await run(test)).toMatchObject({ requested: 2, pending: 2 });
  });

  it('applies the events of the vault only once the tip of the node is at or after the finalized L1 block', async () => {
    const test = fixture();
    const id = await provenRequest(test);
    test.l1.receiptBlocks.set(id, 101n);
    test.l1.vaultLogs.push(vaultLog('Claimed', id, 103n, { relayer: RELAYER, payment: AZTEC }));
    finalize(test.l1, 105n, 2_190n);

    expect(await run(test)).toMatchObject({ run: 1, claimed: 0, locked: 2 });
    test.node.addBlock(2_200);
    expect(await run(test)).toMatchObject({ run: 1, claimed: 1, locked: 0, cost: 1 });
  });

  it('waits at a claim of a request that the node does not report proven yet, and applies the claims before it', async () => {
    const test = fixture();
    const first = await provenRequest(test);
    const later = appRequest();
    test.node.addBlock(2_072, requestTx([later]));
    for (const id of [first, requestIdOf(later)]) {
      test.l1.receiptBlocks.set(id, 101n);
    }
    test.l1.vaultLogs.push(
      vaultLog('Claimed', first, 102n, { relayer: RELAYER, payment: AZTEC }),
      vaultLog('Claimed', requestIdOf(later), 103n, { relayer: RELAYER, payment: AZTEC }),
    );
    finalize(test.l1, 105n, 2_060n);

    expect(await run(test)).toMatchObject({ requested: 1, run: 1, claimed: 1, locked: 2, cost: 1 });
    test.node.proven = 12;
    expect(await run(test)).toMatchObject({ requested: 2, run: 2, claimed: 2, locked: 0, cost: 2 });
  });

  it('reads the events of the vault in ranges of 2,000 blocks, and each block once', async () => {
    const test = fixture();
    const id = await provenRequest(test);
    test.l1.receiptBlocks.set(id, 101n);
    test.l1.vaultLogs.push(vaultLog('Claimed', id, 2_500n, { relayer: RELAYER, payment: AZTEC }));
    finalize(test.l1, 4_500n, 2_060n);

    expect(await run(test)).toMatchObject({ claimed: 1, cost: 1 });
    finalize(test.l1, 4_600n, 2_060n);
    expect(await run(test)).toMatchObject({ claimed: 1, cost: 1 });
    expect(test.l1.logQueries.map(query => [query.fromBlock, query.toBlock])).toEqual([
      [101n, 2_100n],
      [2_101n, 4_100n],
      [4_101n, 4_500n],
      [4_501n, 4_600n],
    ]);
  });

  it.each([
    ['ledger', { LEDGER: `0x${'0d'.repeat(32)}` as Hex }],
    ['executor', { EXECUTOR: OTHER }],
  ])('fails for a vault that serves another %s than the manifest names', async (_name, served) => {
    const test = fixture();
    Object.assign(test.l1.vault, served);

    await expect(run(test)).rejects.toThrow(`relay vault ${VAULT} serves ledger`);
  });
});
