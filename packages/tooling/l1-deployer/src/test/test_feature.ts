import { loadProject } from 'etherplan';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { PublicClient } from 'viem';

import type { RootCommon, bridgeInputs } from '../bridge/prepare_bridge_inputs.js';
import type { FeaturePins } from '../feature/feature_pins.js';
import { featureUnit, verifiedContracts } from '../feature/feature_record.js';
import {
  declaredVariables,
  featureModuleDirectory,
  migrationSubsidyConfigVariables,
  parseFeatureSeed,
  parseFeatureSeedFile,
  parseMigrationSubsidyConfig,
  pinVariable,
  readFeatureSeedFile,
  withFeatureBridges,
} from '../feature/feature_seed.js';
import { featureInputs } from '../feature/prepare_feature_inputs.js';
import { root } from '../lib/commands.js';
import { planRevision, readCurrent, requireAnchor } from '../lib/unit_record.js';
import type { UnitResult } from '../lib/unit_result.js';
import {
  addBridge,
  addFeature,
  featureCandidate,
  featureSeed,
  hex,
  memoryStore,
  tableClient,
} from './fixtures.js';

type Json = Record<string, unknown>;

test('a feature seed names its project, its L2, the bridges it binds and its other variables', () => {
  const seed = parseFeatureSeed(featureSeed({ sUsds: 'brg-susds-v1', dai: 'brg-dai-v1' }));
  assert.deepEqual(Object.keys(seed.bridges), ['dai', 'sUsds']);
  assert.equal(seed.variables.skyDaiAddress, hex('d', 40));
  const base = featureSeed({ sUsds: 'brg-susds-v1' });
  for (const [change, message] of [
    [{ extra: 1 }, /must contain project, rollupVersion, bridges, and variables/],
    [{ project: 'Sky' }, /feature project/],
    [{ rollupVersion: 'v1' }, /feature rollup version/],
    [{ bridges: { 'S-usds': 'brg-susds-v1' } }, /invalid feature bridge role/],
    [{ bridges: { sUsds: 'BRG' } }, /feature bridge sUsds/],
    [{ bridges: { a: 'brg-v1', b: 'brg-v1' } }, /binds a bridge under two roles/],
    [{ variables: { owner: hex('1', 40) } }, /feature variable owner is set by the deployer/],
    [{ variables: { sUsdsPortal: hex('1', 40) } }, /feature variable sUsdsPortal is set by the deployer/],
    [{ variables: { skyDaiAddress: 'PENDING_DAI' } }, /is not reviewed/],
    [{ variables: { skyDaiAddress: { a: 1 } } }, /must be a string, a safe integer, or a boolean/],
  ] as [Json, RegExp][]) {
    assert.throws(() => parseFeatureSeed({ ...base, ...change }), message);
  }
  // A seed that does not bind the DAI bridge sets the DAI Portal of another environment itself.
  const external = parseFeatureSeed(featureSeed({ sUsds: 'brg-susds-v1' }, { daiPortal: hex('1', 40) }));
  assert.equal(external.variables.daiPortal, hex('1', 40));
});

test('pin variables follow the contract ID and the getter of each created contract', () => {
  assert.equal(pinVariable('skyWithdrawalExecutor'), 'skyWithdrawalExecutorCodeHash');
  assert.equal(pinVariable('skyWithdrawalExecutor', 'SUBSIDY'), 'skyWithdrawalExecutorSubsidyCodeHash');
  assert.equal(pinVariable('skyEscrowFactory', 'IMPLEMENTATION'), 'skyEscrowFactoryImplementationCodeHash');
  assert.equal(pinVariable('accountFactory', 'implementation'), 'accountFactoryImplementationCodeHash');
  assert.equal(pinVariable('factory', 'ESCROW_IMPLEMENTATION'), 'factoryEscrowImplementationCodeHash');
});

test('the Sky module declares the pin variables of its pinned contracts', () => {
  const declared = declaredVariables(featureModuleDirectory('sky'));
  for (const name of [
    'skyWithdrawalExecutorCodeHash',
    'skyWithdrawalExecutorSubsidyCodeHash',
    'skyEscrowFactoryCodeHash',
    'skyEscrowFactoryImplementationCodeHash',
    'sUsdsPortal',
    'daiPortal',
  ])
    assert.ok(declared.has(name), name);
});

test('the swap module declares the pin variables of its pinned contract and the DAI bridge role', () => {
  const declared = declaredVariables(featureModuleDirectory('swap'));
  for (const name of ['swapEscrowFactoryCodeHash', 'swapEscrowFactoryImplementationCodeHash', 'daiUnderlying'])
    assert.ok(declared.has(name), name);
});

test('the bridge-on-withdraw modules declare the pin variables of their pinned contract and the DAI bridge role', () => {
  for (const [project, factory] of [
    ['cctp', 'cctpBridgeEscrowFactory'],
    ['across', 'acrossBridgeEscrowFactory'],
  ] as const) {
    const declared = declaredVariables(featureModuleDirectory(project));
    for (const name of [`${factory}CodeHash`, `${factory}ImplementationCodeHash`, 'daiUnderlying'])
      assert.ok(declared.has(name), `${project}: ${name}`);
  }
});

test('the multistep module deploys the Sky converter adapter wherever its seed supplies the converter', async () => {
  const directory = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'oxide-multistep-module-')));
  const file = path.join(directory, 'main.ethp');
  const externals = ['uniswapUniversalRouter', 'weth', 'acrossSpokePool', 'cctpTokenMessenger', 'usdc'];
  const base = {
    mixer: 'oxide/test/fea-multistep',
    ...Object.fromEntries(
      externals.flatMap((name, i) => [
        [`${name}Address`, hex(String(i + 1), 40)],
        [`${name}CodeHash`, hex(String(i + 1), 64)],
      ]),
    ),
  };
  const ids = async (chainId: number, sky: boolean) => {
    const inputs = { ...base, ...(sky ? { skyDaiUsdsAddress: hex('6', 40), skyDaiUsdsCodeHash: hex('6', 64) } : {}) };
    writeFileSync(
      file,
      `chain_id = ${chainId}\nmodule "multistep" {\n  source = ${JSON.stringify(path.relative(directory, featureModuleDirectory('multistep')))}\n` +
        Object.entries(inputs)
          .map(([name, value]) => `  ${name} = ${JSON.stringify(value)}`)
          .join('\n') +
        '\n}\n',
    );
    const { spec } = await loadProject(file, { env: {} });
    return spec.modules!.instances[0]!.resources;
  };
  try {
    for (const chainId of [1, 11155111, 31337]) {
      const without = await ids(chainId, false);
      assert.ok(!without.contract?.skyConverterAdapter);
      assert.ok(!without.external?.skyDaiUsds);
      const supplied = await ids(chainId, true);
      assert.ok(supplied.contract?.skyConverterAdapter);
      assert.ok(supplied.external?.skyDaiUsds);
      assert.equal(Object.keys(supplied.contract!).length, Object.keys(without.contract!).length + 1);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('prepare requires each migration subsidy setting to be a uint128 decimal string', () => {
  const values = {
    targetRelayerProfit: '100000000000000000',
    maxSubsidyPerOperation: (2n ** 128n - 1n).toString(),
    minMigratedAmount: '0',
  };
  assert.deepEqual(parseMigrationSubsidyConfig(values), values);
  for (const [value, message] of [
    [undefined, /the migration feature seed sets no minMigratedAmount/],
    [1000, /minMigratedAmount must be a decimal string that fits uint128/],
    ['01', /minMigratedAmount must be a decimal string that fits uint128/],
    [(2n ** 128n).toString(), /minMigratedAmount must be a decimal string that fits uint128/],
  ] as [string | number | undefined, RegExp][]) {
    const changed: Record<string, string | number | boolean> = { ...values };
    if (value === undefined) delete changed.minMigratedAmount;
    else changed.minMigratedAmount = value;
    assert.throws(() => parseMigrationSubsidyConfig(changed), message);
  }
});

test('every checked-in feature seed parses and sets only variables its module or root consumes', () => {
  const seeds = path.join(root, 'environments/deployments/seeds');
  for (const environment of readdirSync(seeds)) {
    const directory = path.join(seeds, environment, 'features');
    if (!existsSync(directory)) continue;
    for (const file of readdirSync(directory)) {
      const value = JSON.parse(readFileSync(path.join(directory, file), 'utf8'));
      // An example seed is a template with values to fill in, so only its variable names are checked.
      const seed = file.endsWith('example.json') ? value : parseFeatureSeedFile(value);
      const project = featureModuleDirectory(seed.project);
      const declared = new Set([
        ...declaredVariables(project),
        'operationExecutorCodeHash',
        ...(seed.project === 'migration' ? migrationSubsidyConfigVariables : []),
      ]);
      for (const name of Object.keys(seed.variables)) assert.ok(declared.has(name), `${file}: ${name}`);
    }
  }
});

test("a verified feature lists its factory on name-core's dai row unless the row lists it with the seed's fees", async () => {
  const verification = { depositAuth: hex('3', 64), tiers: [] };
  const portal = hex('a', 40);
  const bridges = (daiVerification?: unknown) =>
    ({
      dai: {
        id: 'brg-dai-zkp2',
        variables: { underlyingAddress: hex('d', 40), portal },
        evidence: { oxide: { verification: daiVerification } },
      },
      susds: { id: 'brg-susds-zkp2', variables: { underlyingAddress: hex('5', 40), portal: hex('b', 40) } },
    }) as unknown as Record<string, Awaited<ReturnType<typeof bridgeInputs>>>;
  const factory = hex('f', 40);
  const pins = {
    depositSIPAFactory: { address: factory, codeHash: hex('1', 64), created: [] },
  } as unknown as FeaturePins;
  const nameCore = { forwardingTable: 'main', lastForwardingRow: 'row1', rows: ['dai', 'susds'] };
  const prepare = async (
    live?: PublicClient,
    core: Parameters<typeof featureInputs>[7] = nameCore,
    oxide: unknown = verification,
  ) =>
    (
      await featureInputs(
        'zkpassport',
        'fea-verified-zkp2',
        bridges(oxide),
        { rollupVersion: '679261766' } as RootCommon,
        hex('e', 64),
        live ? pins : {},
        memoryStore('zkpassport'),
        core && { ...core, ...(live ? { live: { table: hex('7', 40), client: live } } : {}) },
      )
    ).variables;
  const unbound = await prepare();
  assert.deepEqual(
    [unbound.forwardingTable, unbound.lastForwardingRow, unbound.daiBridge, unbound.daiUnderlying, unbound.written],
    ['main', 'row1', 'dai', hex('d', 40), true],
  );
  // The seed's fees: a 0.25 DAI sweep tip and no beneficiary fee.
  const seedFees: [bigint, bigint] = [0n, 250000000000000000n];
  for (const [client, written] of [
    [tableClient(undefined, { portal: hex('0', 40) }), true],
    [tableClient('0x1234', { portal }), true],
    [tableClient('0x1234', { portal, fees: seedFees }), false],
  ] as [PublicClient, boolean][])
    assert.equal((await prepare(client)).written, written);
  for (const [run, message] of [
    [
      () => prepare(tableClient('0x1234', { portal, fees: [1n, 250000000000000000n] })),
      /a listed factory keeps its fees/,
    ],
    [() => prepare(tableClient('0x1234', { portal: hex('0', 40) })), /lists no dai row yet/],
    [() => prepare(undefined, nameCore, null), /lists without a verification/],
    [() => prepare(undefined, null), /binds bridge key dai as dai, which is not a row of the selected name-core/],
    [
      () => prepare(undefined, { ...nameCore, rows: ['susds'] }),
      /binds bridge key dai as dai, which is not a row of the selected name-core/,
    ],
  ] as [() => Promise<unknown>, RegExp][])
    await assert.rejects(run, message);
});

test('a feature seed file binds bridge keys, and the run gives the bridge of each key', () => {
  const file = readFeatureSeedFile('v6-prod', 'fea-sky-v6');
  assert.deepEqual(file.bridges, { dai: 'dai', sUsds: 'susds' });
  const keys = { dai: 'brg-dai-v6', susds: 'brg-susds-v6' };
  assert.deepEqual(withFeatureBridges(file, keys).bridges, { dai: 'brg-dai-v6', sUsds: 'brg-susds-v6' });
  assert.deepEqual(withFeatureBridges(file, keys).variables, file.variables);
  assert.throws(() => withFeatureBridges(file, { dai: 'brg-dai-v6' }), /binds bridge key susds as sUsds/);
  // A key that names an Object property is an ordinary key.
  const inherited = { ...file, bridges: { dai: 'constructor' } };
  assert.deepEqual(withFeatureBridges(inherited, { constructor: 'brg-dai-v6' }).bridges, { dai: 'brg-dai-v6' });
  assert.throws(
    () => withFeatureBridges(inherited, {}),
    /binds bridge key constructor as dai, and the run gives no bridge/,
  );
});

test('a feature ID stays on its project, its L2 and the bridges it binds', () => {
  const store = memoryStore();
  const susds = addBridge(store, 'brg-susds-v1');
  const bridges = { sUsds: { id: 'brg-susds-v1', ref: susds.ref } };
  addFeature(store, 'fea-sky-v1', bridges);
  const current = readCurrent(store, featureUnit, 'fea-sky-v1')!;
  // New contracts publish a new revision of the same ID.
  const redeployed = featureCandidate(store, 'fea-sky-v1', bridges, {
    contracts: {
      skyWithdrawalExecutor: {
        address: hex('7', 40),
        codeHash: hex('7', 64),
        deployment: {
          blockNumber: '2',
          transactionHash: hex('7', 64),
          blockHash: hex('9', 64),
          codeHash: hex('7', 64),
        },
        created: [],
      },
    },
  });
  assert.ok(planRevision(store, featureUnit, 'fea-sky-v1', redeployed as never).value);
  // Another L2 or another bridge needs a new feature ID.
  const moved = featureCandidate(store, 'fea-sky-v1', bridges, { rollup: hex('8', 40) });
  assert.throws(() => requireAnchor(featureUnit, current, moved as never, (moved as Json).requires as never), /rollup/);
  const other = addBridge(store, 'brg-susds-v2');
  const rebound = featureCandidate(store, 'fea-sky-v1', { sUsds: { id: 'brg-susds-v2', ref: other.ref } });
  assert.throws(() => planRevision(store, featureUnit, 'fea-sky-v1', rebound as never), /fixed for fea-sky-v1/);
  // A record binds exactly the bridges its seed names.
  assert.throws(
    () => store.addRecord(featureUnit, 'fea-sky-v2', featureCandidate(store, 'fea-sky-v2', bridges, { requires: {} })),
    /exactly the bridges its seed binds/,
  );
});

test('feature receipts accept environment workspaces and preserve legacy evidence without a new revision', () => {
  const store = memoryStore();
  const bridge = addBridge(store, 'brg-susds-v1');
  const bridges = { sUsds: { id: 'brg-susds-v1', ref: bridge.ref } };
  const legacy = addFeature(store, 'fea-sky-v1', bridges);
  const candidate = featureCandidate(store, 'fea-sky-v1', bridges, { workspace: 'v6-staging' });
  assert.equal(planRevision(store, featureUnit, 'fea-sky-v1', candidate as never).value, undefined);
  assert.equal(readCurrent(store, featureUnit, 'fea-sky-v1')!.ref.sha256, legacy.sha256);
  const ownerCalls = { setConfig: { address: hex('7', 40), transactions: [hex('8', 64)] } };
  store.addRecord(
    featureUnit,
    'fea-sky-v2',
    featureCandidate(store, 'fea-sky-v2', bridges, { workspace: 'v6-staging', ownerCalls }),
  );
  assert.equal(readCurrent(store, featureUnit, 'fea-sky-v2')!.record.workspace, 'v6-staging');
  assert.deepEqual(readCurrent(store, featureUnit, 'fea-sky-v2')!.record.ownerCalls, ownerCalls);
  for (const workspace of ['devnext', 'v6-staging__fea-other']) {
    assert.throws(
      () => store.addRecord(featureUnit, 'fea-sky-v3', featureCandidate(store, 'fea-sky-v3', bridges, { workspace })),
      /workspace differs from feature identity/,
    );
  }
});

test('a feature record takes each contract of the root result with its creation proof', () => {
  const proof = {
    address: hex('5', 40),
    blockNumber: '3',
    transactionHash: hex('1', 64),
    blockHash: hex('2', 64),
    codeHash: hex('3', 64),
    createdCode: [{ getter: 'SUBSIDY', address: hex('6', 40), codeHash: hex('4', 64) }],
  };
  const unit = (executor: object) =>
    ({
      external: { skyDai: { address: hex('8', 40), transactions: [] } },
      contract: { skyWithdrawalExecutor: { transactions: [], ...executor } },
      call: {},
    }) as unknown as UnitResult;
  const contracts = verifiedContracts(unit({ address: hex('5', 40), creationProof: proof }));
  assert.equal(contracts.skyWithdrawalExecutor!.codeHash, hex('3', 64));
  assert.deepEqual(contracts.skyWithdrawalExecutor!.created, [
    { getter: 'SUBSIDY', address: hex('6', 40), codeHash: hex('4', 64) },
  ]);
  assert.throws(() => verifiedContracts(unit({ address: hex('5', 40) })), /creation proof/);
  assert.throws(
    () => verifiedContracts(unit({ address: hex('7', 40), creationProof: proof })),
    /differs from its recorded address/,
  );
});
