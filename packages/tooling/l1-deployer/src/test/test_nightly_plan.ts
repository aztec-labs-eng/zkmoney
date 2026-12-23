import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { readFeatureSeedFile } from '../feature/feature_seed.js';
import { readFeesSeed } from '../fees/fees.js';
import { readForwardingTableSeed } from '../forwarding_table/forwarding_table.js';
import { sharedSeeds } from '../lib/environment.js';
import { seedName } from '../lib/seed_name.js';
import { targetsDirectory } from '../lib/targets.js';
import { readNameCoreSeed } from '../names/name_core.js';
import { rowTypeFees, sweepFeeRows } from '../names/table_rows.js';
import {
  type CurrentDeployment,
  type NightlyInputs,
  type NightlyPlan,
  parseNightlyConfig,
  planNightlyIds,
} from '../nightly/plan_nightly_ids.js';
import { feesSeed, hex } from './fixtures.js';

const environment = 'v6-dev';
const seed = (name: string) => `${name}-test`;
const config = parseNightlyConfig({ features: ['mig', 'multistep'] }, 'nightly');

function inputs(): NightlyInputs {
  return {
    chain: { chainId: 11155111, genesisHash: hex('1', 64) },
    oxide: {
      deploymentId: 'dep-globals',
      rollupVersion: '679261766',
      portalOwner: hex('a', 40),
      bridges: {
        susds: { id: 'brg-susds-globals', token: hex('e', 40), portal: hex('f', 40) },
        dai: { id: 'brg-dai-globals', token: '0x6b9ef1a089feeff90695ac7cf19be39f4b8a0334', portal: hex('d', 40) },
        weth: { id: 'brg-weth-globals', token: '0xfff9976782d46cc05630d1f6ebab18b2324d6b14', portal: hex('8', 40) },
        tsta: { id: 'brg-tsta-globals', token: '0xbb592dc0837469197e07427f07d0da797f37cd0a', portal: hex('4', 40) },
        tstb: { id: 'brg-tstb-globals', token: '0x98254a8205051a72fc94540f676b578a9dbcf744', portal: hex('5', 40) },
        tstc: { id: 'brg-tstc-globals', token: '0x8442f5cff664f8cc002227b824a3ab2286e39470', portal: hex('6', 40) },
        tstd: { id: 'brg-tstd-globals', token: '0xd2c26c2ba06d1134f82f03bcf7e17f40fe425675', portal: hex('7', 40) },
      },
    },
    nameOwner: hex('a', 40),
    domainOwner: hex('b', 40),
    operator: hex('c', 40),
    accountsSeedSha256: null,
    features: {
      mig: { project: 'migration', bridges: { destination: 'dai' } },
      multistep: readFeatureSeedFile(environment, seed('fea-multistep')),
    },
    beneficiaryRow: readForwardingTableSeed(environment, seed('ftb')).seed.beneficiaryRow,
    sweepFees: readNameCoreSeed(environment, seed('nc')).seed.sweepFees,
    fees: {
      ...readFeesSeed(environment, seed('fee')).seed,
      pool: { ...feesSeed.pool },
      relayPool: { ...feesSeed.relayPool },
    },
    relayVault: hex('7', 40),
    code: { operationExecutor: hex('1', 64), forwardingTable: hex('2', 64), broadcasterClassId: hex('3', 64) },
  };
}

// The deployment that a plan publishes, as the next night reads it back.
function published(plan: NightlyPlan, given: NightlyInputs, features = config.features): CurrentDeployment {
  const { oxide } = given;
  return {
    id: plan.deploymentId,
    accounts: plan.accountsId,
    bridges: plan.bridgeIds,
    features: features.map(key => plan.featureIds[key]!),
    nameCore: plan.nameCoreId,
    forwardingTable: {
      id: plan.forwardingTableId,
      owner: given.nameOwner,
      rollupVersion: oxide.rollupVersion,
      beneficiaryRow: given.beneficiaryRow,
      codeMatches: true,
    },
    tableRows: Object.fromEntries(
      sweepFeeRows(given.sweepFees).map(key => [
        oxide.bridges[key]!.token,
        { portal: oxide.bridges[key]!.portal, fees: rowTypeFees(given.sweepFees, key) },
      ]),
    ),
  };
}

function unitIds(plan: NightlyPlan): Record<string, string> {
  return {
    chn: plan.channelId,
    acc: plan.accountsId,
    nc: plan.nameCoreId,
    rop: plan.operatorId,
    fee: plan.feesId,
    ftb: plan.forwardingTableId,
    dep: plan.deploymentId,
    ...Object.fromEntries(Object.entries(plan.featureIds).map(([key, id]) => [`fea-${key}`, id])),
  };
}

// The units whose IDs differ between two plans.
function moved(a: NightlyPlan, b: NightlyPlan): string[] {
  const before = unitIds(a);
  return Object.entries(unitIds(b))
    .filter(([name, id]) => before[name] !== id)
    .map(([name]) => name)
    .sort();
}

type Reader = (plan: NightlyPlan, given: NightlyInputs) => CurrentDeployment;

// The first night's plan, and the next night's plan from the inputs that `change` edits and the deployment that
// `read` gives back.
function night(change: (given: NightlyInputs) => void, read: Reader = published) {
  const first = inputs();
  const plan = planNightlyIds(config, first, null);
  const next = inputs();
  change(next);
  return { plan, next: planNightlyIds(config, next, read(plan, first)) };
}

test('a nightly configuration lists the features of the app', () => {
  assert.deepEqual(parseNightlyConfig({}, 'n'), { features: [] });
  assert.deepEqual(parseNightlyConfig({ features: ['multistep', 'mig'] }, 'n'), { features: ['mig', 'multistep'] });
  for (const [value, message] of [
    [{ features: ['mig', 'mig'] }, /twice/],
    [{ features: ['Mig'] }, /list of feature keys/],
    [{ branch: 'main' }, /unknown fields: branch/],
  ] as const) {
    assert.throws(() => parseNightlyConfig(value, 'n'), message);
  }
});

test('the same inputs plan the same IDs, each its seed name and a hyphen-free label, and the next night keeps them', () => {
  const first = planNightlyIds(config, inputs(), null);
  assert.deepEqual(planNightlyIds(config, inputs(), null), first);
  for (const [name, id] of Object.entries(unitIds(first))) {
    assert.match(id, /^[a-z-]+-[0-9a-f]{8}$/, name);
    assert.equal(seedName(environment, id), name);
  }
  assert.deepEqual(first.bridgeIds, {
    dai: 'brg-dai-globals',
    susds: 'brg-susds-globals',
    tsta: 'brg-tsta-globals',
    tstb: 'brg-tstb-globals',
    tstc: 'brg-tstc-globals',
    tstd: 'brg-tstd-globals',
    weth: 'brg-weth-globals',
  });
  assert.deepEqual(planNightlyIds(config, inputs(), published(first, inputs())), first);
});

test('the wallet pins the Portal of the first bridge key of the app', () => {
  assert.equal(planNightlyIds(config, inputs(), null).portal, hex('d', 40));
  // A bridge of Oxide's deployment that the app does not serve sorts first, and the wallet still pins the app's.
  const given = inputs();
  given.oxide.bridges.aztec = { id: 'brg-aztec-globals', token: hex('1', 40), portal: hex('2', 40) };
  assert.equal(planNightlyIds(config, given, null).portal, hex('d', 40));
});

test('a changed fixed input moves its unit and the units that depend on it, and nothing else', () => {
  const cases: [string, (given: NightlyInputs) => void, string[]][] = [
    ['executor code', given => (given.code.operationExecutor = hex('9', 64)), ['chn']],
    ['Broadcaster class', given => (given.code.broadcasterClassId = hex('9', 64)), ['chn']],
    ['operator', given => (given.operator = hex('9', 40)), ['rop']],
    ['domain owner', given => (given.domainOwner = hex('9', 40)), ['acc', 'dep', 'nc', 'rop']],
    ['name owner', given => (given.nameOwner = hex('9', 40)), ['acc', 'dep', 'ftb', 'nc', 'rop']],
    ['Portal owner', given => (given.oxide.portalOwner = hex('9', 40)), ['fee']],
    ['pool terms', given => (given.fees.pool.amountPerPeriod = '1'), ['fee']],
    ['pool minimum', given => (given.fees.pool.minFundableBalance = '1'), []],
    ['relay pool terms', given => (given.fees.relayPool.amountPerPeriod = '1'), ['fee']],
    ['relay pool minimum', given => (given.fees.relayPool.minFundableBalance = '1'), []],
    ['relay vault', given => (given.relayVault = hex('9', 40)), ['fee']],
    ['ClaimFPC', given => (given.fees.claimFpc.classId = hex('9', 64)), ['fee']],
    ['feature project', given => (given.features.mig!.project = 'multistep'), ['dep', 'fea-mig']],
    [
      "Oxide's bridges",
      given => (given.oxide.bridges.dai = { ...given.oxide.bridges.dai!, id: 'brg-dai-two', portal: hex('7', 40) }),
      ['dep', 'fea-mig', 'ftb'],
    ],
    ['L2', given => (given.oxide.rollupVersion = '1'), ['chn', 'dep', 'fea-mig', 'fea-multistep', 'fee', 'ftb']],
  ];
  for (const [name, change, units] of cases) {
    const { plan, next } = night(change);
    assert.deepEqual(moved(plan, next), units, name);
  }
});

test("the forwarding table stays while a night only appends to it and runs this build's code", () => {
  // A new token is a new row.
  const row = night(given => {
    given.oxide.bridges.usdc = { id: 'brg-usdc-globals', token: hex('5', 40), portal: hex('6', 40) };
    given.sweepFees.deposit!.usdc = { sweepTip: '1', beneficiaryFee: '0' };
  });
  assert.deepEqual(moved(row.plan, row.next), []);
  assert.equal(row.next.bridgeIds.usdc, 'brg-usdc-globals');
  // A listed factory keeps its fees, so a new fee needs a new table while name-core keeps its factories.
  const fee = night(given => (given.sweepFees.deposit!.dai = { sweepTip: '1', beneficiaryFee: '0' }));
  assert.deepEqual(moved(fee.plan, fee.next), ['ftb']);
  // A new name-core lists new factories, so the table stays.
  const factories = night(given => {
    given.domainOwner = hex('9', 40);
    given.sweepFees.deposit!.dai = { sweepTip: '1', beneficiaryFee: '0' };
  });
  assert.deepEqual(moved(factories.plan, factories.next), ['acc', 'dep', 'nc', 'rop']);
  // New table code gives the table another address.
  const code = night(
    given => (given.code.forwardingTable = hex('9', 64)),
    (plan, given) => {
      const current = published(plan, given);
      return { ...current, forwardingTable: { ...current.forwardingTable, codeMatches: false } };
    },
  );
  assert.deepEqual(moved(code.plan, code.next), ['ftb']);
  // A name-core that records no rows does not show what the table lists.
  const unknown = night(
    () => {},
    (plan, given) => ({ ...published(plan, given), tableRows: null }),
  );
  assert.deepEqual(moved(unknown.plan, unknown.next), ['ftb']);
});

test('the deployment stays while it only gains, and a replacement never returns to an earlier ID', () => {
  const given = inputs();
  const plain = planNightlyIds({ ...config, features: [] }, given, null);
  const featured = planNightlyIds(config, given, published(plain, given, []));
  assert.equal(featured.deploymentId, plain.deploymentId);
  const dropped = planNightlyIds({ ...config, features: [] }, given, published(featured, given));
  assert.notEqual(dropped.deploymentId, plain.deploymentId);
  assert.notEqual(dropped.deploymentId, featured.deploymentId);
  // A rerun of the same night plans the same IDs.
  assert.deepEqual(planNightlyIds({ ...config, features: [] }, given, published(featured, given)), dropped);
  // A bridge cannot leave a deployment.
  const fewer = inputs();
  delete fewer.sweepFees.deposit!.susds;
  assert.notEqual(planNightlyIds(config, fewer, published(featured, given)).deploymentId, featured.deploymentId);
});

test('the bridges of a night are the rows of the name-core seed', () => {
  const given = inputs();
  delete given.oxide.bridges.susds;
  assert.throws(() => planNightlyIds(config, given, null), /dep-globals lists no bridge susds/);
  const feature = inputs();
  feature.features.mig!.bridges = { destination: 'usdc' };
  assert.throws(() => planNightlyIds(config, feature, null), /binds row usdc, which the name-core seed lacks/);
});

test('every nightly target sets sharedSeeds and has the seeds of its units', () => {
  for (const file of readdirSync(targetsDirectory).filter(name => name.endsWith('.json'))) {
    const target = JSON.parse(readFileSync(path.join(targetsDirectory, file), 'utf8'));
    const nightly = target.oxidePeriphery?.nightly;
    if (nightly === undefined) continue;
    const oxide = target.oxidePeriphery.oxideEnvironment;
    assert.equal(sharedSeeds(oxide), true, `${file} sharedSeeds`);
    for (const key of parseNightlyConfig(nightly, file).features) readFeatureSeedFile(oxide, seed(`fea-${key}`));
    readFeesSeed(oxide, seed('fee'));
    readForwardingTableSeed(oxide, seed('ftb'));
    readNameCoreSeed(oxide, seed('nc'));
  }
});
