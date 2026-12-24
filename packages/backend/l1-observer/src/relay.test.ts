import { describe, expect, it } from 'vitest';
import type { Address, Hex, PublicClient } from 'viem';

import type { NodesByLabel } from './aztec_node.js';
import type { Deadline } from './checks.js';
import { parseManifest } from './deployment_manifest.js';
import {
  type RelayState,
  type RelayStore,
  S3RelayStore,
  emptyRelayState,
  parseRelayState,
  updateRelay,
} from './relay.js';
import {
  APP,
  AZTEC,
  FEE_ASSET,
  FEE_JAR,
  FEE_POOL,
  FPC_FUNDER_FEE_POOL,
  FakeRelayL1,
  FakeRelayNode,
  OPEN,
  OTHER_APP,
  RELAYER,
  RELAY_FUNDER,
  VAULT,
  memoryStore,
  relayEntry,
  requestIdOf,
  requestParams,
  requestTx,
  spender,
} from './test_fixtures.js';
import {
  MANIFEST_URL,
  TOKEN,
  deploymentOf,
  entry,
  manifestOf,
  portalTokensOf,
  releasesDocument,
} from './test_helpers.js';

const NOW = 2_130;
const USDC = '0x0000000000000000000000000000000000000501' as Address;
const OTHER_PORTAL = '0x0000000000000000000000000000000000000502' as Address;
const OTHER_VAULT = '0x0000000000000000000000000000000000000503' as Address;
const FEES = relayEntry().fees as Record<string, unknown>;
const LOCATION = { bucket: 'oxide-l1-observer-state-dev', key: 'l1-observer/relay.json' };

interface Fixture {
  node: FakeRelayNode;
  l1: FakeRelayL1;
  manifest: ReturnType<typeof manifestOf>;
  nodes: NodesByLabel;
  store: ReturnType<typeof memoryStore<RelayState>>;
}

/** A deployment that relays, with a funded ClaimFPC, a FeePool that serves both funders, and a connected node. */
async function fixture(entries = [relayEntry()]): Promise<Fixture> {
  const node = new FakeRelayNode(10, 1_990);
  await node.setBalances(APP, { relay: 2_800n * AZTEC, feeJuice: 1_200n * AZTEC });
  const l1 = new FakeRelayL1();
  l1.tokens.set(USDC, { symbol: 'USDC', decimals: 6 });
  l1.remainders.set(APP, 40n * AZTEC);
  l1.feePool.balance = 130_000n * AZTEC;
  l1.feePool.spenders = [
    spender(FPC_FUNDER_FEE_POOL, { activeUntil: BigInt(NOW) + 1_000n, lastPulledAt: BigInt(NOW) }),
    spender(RELAY_FUNDER, { activeUntil: BigInt(NOW) + 2_000n, lastPulledAt: BigInt(NOW) }),
  ];
  l1.feePool.available.set(FPC_FUNDER_FEE_POOL, 600n * AZTEC);
  l1.feePool.available.set(RELAY_FUNDER, 150n * AZTEC);
  const manifest = manifestOf(entries);
  const nodes: NodesByLabel = new Map(manifest.deployments.map(deployment => [deployment.label, node.asNode()]));
  return { node, l1, manifest, nodes, store: memoryStore(emptyRelayState) };
}

function run(test: Fixture, store: RelayStore = test.store, deadline: Deadline = OPEN) {
  return updateRelay({
    client: test.l1.asClient<PublicClient>(),
    manifest: test.manifest,
    portalTokens: portalTokensOf(test.manifest),
    nodes: test.nodes,
    store,
    nowSeconds: NOW,
    deadline,
  });
}

function request(app = APP) {
  return { app, params: requestParams() };
}

const FUNDING = {
  vaultRemainder: 40,
  feePoolBalance: 130_000,
  funders: [
    { funder: 'fee_juice', available: 600, timeLeftSeconds: 1_000 },
    { funder: 'relay', available: 150, timeLeftSeconds: 2_000 },
  ],
};
const BALANCES = { relay: 2_800, feeJuice: 1_200 };
const NO_FEES = { jar: [{ symbol: 'DAI', amount: 0 }], feePool: 0, feeAssetPerUsd: 130 };
const NO_REQUESTS = {
  requested: 0,
  run: 0,
  claimed: 0,
  expired: 0,
  refunded: 0,
  pending: 0,
  pendingOldestAgeSeconds: 0,
  unrefunded: 0,
  locked: 0,
  cost: 0,
};

describe('updateRelay', () => {
  it.each([
    ['no relay deployment', entry()],
    ['its fee contracts and no relay deployment', entry({ fees: FEES })],
  ])('reports nothing for a manifest that names %s, and reads neither its state nor L1', async (_name, named) => {
    const test = await fixture([named]);
    test.l1.failing.add('getBlock');
    const unreadable = { load: () => Promise.reject(new Error('state read')), save: () => Promise.resolve() };

    expect(await run(test, unreadable)).toEqual({ value: new Map(), failures: [] });
  });

  it('reads the requests, the balances, the funding and the fees of a label, and keeps its state in the store', async () => {
    const test = await fixture([relayEntry({ feeToken: USDC })]);
    const requested = request();
    test.node.addBlock(2_060, requestTx([requested]));
    test.l1.transfers.push({ token: TOKEN, to: FEE_JAR, value: 9n * AZTEC, blockNumber: 100n });

    expect(await run(test)).toEqual({
      value: new Map([
        [
          'v1',
          {
            requests: { ...NO_REQUESTS, pending: 1, pendingOldestAgeSeconds: 70, locked: 2 },
            balances: BALANCES,
            funding: FUNDING,
            fees: {
              jar: [
                { symbol: 'DAI', amount: 0 },
                { symbol: 'USDC', amount: 0 },
              ],
              feePool: 0,
              feeAssetPerUsd: 130,
            },
          },
        ],
      ]),
      failures: [],
    });

    const id = requestIdOf(requested);
    test.node.proven = 11;
    test.l1.receiptBlocks.set(id, 101n);
    test.l1.vaultLogs.push({
      eventName: 'Claimed',
      args: { requestId: id, relayer: RELAYER, payment: (3n * AZTEC) / 2n },
      blockNumber: 103n,
      logIndex: 0,
    });
    test.l1.transfers.push(
      { token: TOKEN, to: FEE_JAR, value: 30n * AZTEC, blockNumber: 102n },
      { token: USDC, to: FEE_JAR, value: 2_500_000n, blockNumber: 102n },
      { token: FEE_ASSET, to: FEE_POOL, value: 12n * AZTEC, blockNumber: 104n },
    );
    test.l1.finalized = { number: 105n, timestamp: 2_060n };

    const { value, failures } = await run(test);

    expect(failures).toEqual([]);
    expect(value.get('v1')).toMatchObject({
      requests: { ...NO_REQUESTS, requested: 1, run: 1, claimed: 1, cost: 1.5 },
      fees: {
        jar: [
          { symbol: 'DAI', amount: 30 },
          { symbol: 'USDC', amount: 2.5 },
        ],
        feePool: 12,
      },
    });
  });

  it('follows the requests of two labels on one ledger in one scan, each by the ClaimFPC of its label', async () => {
    const other = relayEntry({ label: 'v2', portal: OTHER_PORTAL, fees: { ...FEES, fpcBeneficiary: OTHER_APP } });
    const test = await fixture([relayEntry(), other]);
    test.node.addBlock(2_060, requestTx([request(), request(OTHER_APP)]), requestTx([request(OTHER_APP)]));

    const { value, failures } = await run(test);

    expect(failures).toEqual([]);
    expect(value.get('v1')?.requests).toMatchObject({ pending: 1, locked: 2 });
    expect(value.get('v2')?.requests).toMatchObject({ pending: 2, locked: 4 });
    expect(value.get('v2')?.balances).toEqual({ relay: 0, feeJuice: 0 });
    expect(test.node.logQueries).toEqual([{ fromBlock: 11, toBlock: 12 }]);
  });

  it('reports the L1 readings of a label whose node is not connected, without its requests and L2 balances', async () => {
    const test = await fixture();
    test.nodes.clear();

    expect(await run(test)).toEqual({
      value: new Map([['v1', { funding: FUNDING, fees: NO_FEES }]]),
      failures: [],
    });
  });

  it.each([
    [
      'the funding',
      (test: Fixture) => test.l1.failing.add('remainders'),
      'remainders failed',
      { requests: NO_REQUESTS, balances: BALANCES, fees: NO_FEES },
    ],
    [
      'the requests',
      (test: Fixture) => Object.assign(test.l1.vault, { LEDGER: `0x${'0d'.repeat(32)}` as Hex }),
      `relay vault ${VAULT} serves ledger`,
      { balances: BALANCES, funding: FUNDING, fees: NO_FEES },
    ],
    [
      'the fees',
      (test: Fixture) => test.l1.failing.add('quote'),
      'quote failed',
      { requests: NO_REQUESTS, balances: BALANCES, funding: FUNDING },
    ],
    [
      'the L2 balances',
      (test: Fixture) => Object.assign(test.node, { getPublicStorageAt: () => Promise.reject(new Error('node down')) }),
      'node down',
      { requests: NO_REQUESTS, funding: FUNDING, fees: NO_FEES },
    ],
  ])('fails the label and reports its other readings when %s cannot be read', async (_name, breakIt, message, rest) => {
    const test = await fixture();
    breakIt(test);

    const { value, failures } = await run(test);

    expect(failures.map(failure => failure.label)).toEqual(['v1']);
    expect(failures[0].error.message).toContain(message);
    expect(value).toEqual(new Map([['v1', rest]]));
  });

  it('saves the state of the scans that ran when another reading fails', async () => {
    const test = await fixture();
    test.node.addBlock(2_060, requestTx([request()]));
    test.l1.failing.add('quote');
    await run(test);
    test.l1.failing.clear();
    test.node.dropFrom(11);

    const { value } = await run(test);

    expect(value.get('v1')?.requests).toMatchObject({ pending: 0, locked: 0 });
    expect(parseRelayState(test.store.saved!, 'saved')).toMatchObject({
      ledgers: { [relayEntry().relayLedger as string]: { cursor: 10, requests: [] } },
      inflows: { [FEE_JAR.toLowerCase()]: { cursor: '100' }, [FEE_POOL.toLowerCase()]: { cursor: '100' } },
    });
  });

  it('does not save the state after the check deadline passes, so a late check cannot undo a newer run', async () => {
    const test = await fixture();

    await expect(run(test, test.store, { expired: true, stopScan: false })).rejects.toThrow(
      'check deadline passed before save',
    );

    expect(test.store.saved).toBeUndefined();
  });

  it.each([
    [
      'a relay deployment without its funder and its fee jar',
      [relayEntry({ relayFunder: undefined, fees: { ...FEES, jar: undefined } })],
      'label v1 names a relay deployment without relayFunder, fees.jar',
    ],
    [
      'a relay deployment without fee contracts',
      [relayEntry({ fees: undefined })],
      'label v1 names a relay deployment without fees.fpcBeneficiary, fees.feeAsset, fees.feePool, fees.fpcFunderFeePool, fees.jar, fees.thresholdSetter',
    ],
  ])('fails a label that names %s, and reports the other label', async (_name, [broken], message) => {
    const test = await fixture([broken, relayEntry({ label: 'v2', portal: OTHER_PORTAL })]);

    const { value, failures } = await run(test);

    expect(failures).toEqual([{ label: 'v1', error: new Error(message) }]);
    expect(value).toEqual(
      new Map([['v2', { requests: NO_REQUESTS, balances: BALANCES, funding: FUNDING, fees: NO_FEES }]]),
    );
  });

  it('fails a label whose bridges name two relay deployments', async () => {
    const test = await fixture();
    const deployment = deploymentOf(relayEntry(), relayEntry({ portal: OTHER_PORTAL }));
    const [first, second] = deployment.bridges as Record<string, unknown>[];
    test.manifest = parseManifest(
      MANIFEST_URL,
      releasesDocument([{ ...deployment, bridges: [first, { ...second, relayVault: OTHER_VAULT }] }]),
    );

    expect(await run(test)).toEqual({
      value: new Map(),
      failures: [{ label: 'v1', error: new Error('the entries of label v1 name 2 relay deployments') }],
    });
  });

  it('fails the label that names the ledger of another label with another vault', async () => {
    const test = await fixture([
      relayEntry(),
      relayEntry({ label: 'v2', portal: OTHER_PORTAL, relayVault: OTHER_VAULT }),
    ]);
    test.node.addBlock(2_060, requestTx([request()]));

    const { value, failures } = await run(test);

    expect(failures).toEqual([
      {
        label: 'v2',
        error: new Error(
          `labels v1 and v2 name relay ledger ${relayEntry().relayLedger as string} with another vault or executor`,
        ),
      },
    ]);
    expect(value.get('v1')?.requests).toMatchObject({ pending: 1 });
    expect(value.get('v2')).toEqual({ balances: BALANCES, funding: FUNDING, fees: NO_FEES });
  });
});

describe('S3RelayStore', () => {
  it('starts from an empty state when the object is missing', async () => {
    await expect(new S3RelayStore(LOCATION, fakeS3()).load()).resolves.toEqual(emptyRelayState());
  });

  it('round-trips the state of a run through the object', async () => {
    const test = await fixture();
    test.node.addBlock(2_060, requestTx([request()]));
    await run(test);
    const state = parseRelayState(test.store.saved!, 'saved');
    const s3 = fakeS3();
    const store = new S3RelayStore(LOCATION, s3);

    await store.save(state);

    expect(s3.writes).toEqual([{ Bucket: LOCATION.bucket, Key: LOCATION.key, ContentType: 'application/json' }]);
    expect(state.ledgers[relayEntry().relayLedger as string].requests).toHaveLength(1);
    await expect(store.load()).resolves.toEqual(state);
  });

  it.each([
    ['of another schema version', { ...emptyRelayState(), schemaVersion: 2 }],
    ['without its ledgers', { schemaVersion: 1, inflows: {} }],
    ['that is not an object', null],
  ])('rejects a state %s', (_name, state) => {
    expect(() => parseRelayState(JSON.stringify(state), 'test')).toThrow('test is not a version 1 relay state');
  });
});

function fakeS3() {
  let body: string | undefined;
  const writes: { Bucket?: string; Key?: string; ContentType?: string }[] = [];
  return {
    writes,
    send: (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      if (command.constructor.name === 'PutObjectCommand') {
        const { Bucket, Key, ContentType, Body } = command.input as Record<string, string>;
        writes.push({ Bucket, Key, ContentType });
        body = Body;
        return Promise.resolve({});
      }
      if (body === undefined) {
        return Promise.reject(Object.assign(new Error('missing'), { name: 'NoSuchKey' }));
      }
      const value = body;
      return Promise.resolve({ Body: { transformToString: () => Promise.resolve(value) } });
    },
  };
}
