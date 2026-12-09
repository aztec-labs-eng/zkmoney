import { loadProject } from 'etherplan';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { oxideRoot, root } from '../lib/commands.js';

type Json = Record<string, unknown>;
type RootIds = { ids: string[]; contracts: Record<string, { salt?: unknown; saltDerivation?: unknown; args?: unknown }> };

// Synthetic inputs for every variable of the roots, and Oxide's root at c6806ecc (before oxide#1678 split it) loaded
// with them: the logical ID of each resource, and the salt and constructor arguments of each contract.
const fixtures = path.join(root, 'src/test/fixtures');
const inputs = JSON.parse(readFileSync(path.join(fixtures, 'root-inputs.json'), 'utf8')) as Json;
const oxide = JSON.parse(readFileSync(path.join(fixtures, 'oxide-c6806ecc-root.json'), 'utf8')) as {
  ids: { id: string }[];
  contracts: RootIds['contracts'];
};
const bridgeKeys = Object.keys(inputs.bridges as Json).sort();
// The modules that deploy and list the SIPA factory of each SIPA type, which oxide's earlier root did not have. The
// comparisons leave them out.
const factoryModules = ['nameCore', 'nameRow', 'forwardingRow'];
// The fees are newer than oxide's earlier root, so the comparisons leave them out too.
const addedModules = ['fees'];
const redesigned = (id: string) =>
  [...factoryModules, ...addedModules].some(module =>
    new RegExp(`(^|:)module[0-9]+_${module.length}_${module}_`).test(id),
  );

// The logical ID that Etherplan gives a resource of a keyed module instance.
const resourceId = (module: string, key: string, name: string) =>
  `module2_${module.length}_${module}_k${key.length}_${key}_${name}`;

// Loads a root with the inputs that it declares, after `changed`.
async function loadRoot(main: string, changed: Json = {}) {
  const declared = new Set(
    [...readFileSync(path.join(path.dirname(main), 'variables.ethp'), 'utf8').matchAll(/^variable "([A-Za-z0-9_]+)"/gm)].map(
      match => match[1]!,
    ),
  );
  const directory = mkdtempSync(path.join(os.tmpdir(), 'zkmoney-root-reuse-'));
  try {
    const file = path.join(directory, 'root.ethpvars');
    writeFileSync(
      file,
      Object.entries({ ...inputs, ...changed })
        .filter(([name]) => declared.has(name))
        .map(([name, value]) => `${name} = ${JSON.stringify(value)}\n`)
        .join(''),
    );
    return (await loadProject(main, { workspace: 'default', varFiles: [file] })).spec;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function rootIds(main: string): Promise<RootIds> {
  const spec = await loadRoot(main);
  const ids = spec.modules!.instances
    .flatMap(instance =>
      Object.values(instance.resources).flatMap(byName => Object.values(byName as Record<string, string>)),
    )
    .filter(id => !redesigned(id));
  const contracts = Object.fromEntries(
    spec.contracts
      .filter(contract => !redesigned(contract.id))
      .map(contract => [contract.id, { salt: contract.salt, saltDerivation: contract.saltDerivation, args: contract.args }]),
  );
  return { ids, contracts };
}

// Oxide's root took each Portal from its portal module. zk.money's root takes the Portal that the bridges file lists,
// as a value or through the bridge module's external Portal, which is at that address.
const portalRef = /^(?:contracts\.module2_6_portal|externals\.module2_6_bridge)_k[0-9]+_(.+)_portal\.address$/;
function withListedPortals(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withListedPortals);
  const ref = (value as { ref?: unknown } | null)?.ref;
  const key = typeof ref === 'string' ? portalRef.exec(ref)?.[1] : undefined;
  return key === undefined ? value : ((inputs.bridges as Record<string, Json>)[key]!.portal as string);
}

test("zk.money's root and oxide's slim root hold every resource of oxide's earlier root, under its logical IDs", async () => {
  const zk = new Set((await rootIds(path.join(root, 'etherplan/deployment/main.ethp'))).ids);
  const slim = new Set((await rootIds(path.join(oxideRoot, 'etherplan/deployment/main.ethp'))).ids);
  // Oxide's root deploys no ProverSubsidy since oxide#1546, so neither root holds the earlier root's or its rate call.
  const earlier = new Set(
    oxide.ids.map(item => item.id).filter(id => !redesigned(id) && !/_(proverSubsidy|setProverSubsidy)$/.test(id)),
  );
  // The only new resources are the Portals, which zk.money's root reads as externals.
  assert.deepEqual(
    [...zk].filter(id => !earlier.has(id)).sort(),
    bridgeKeys.map(key => `external:${resourceId('bridge', key, 'portal')}`).sort(),
  );
  assert.deepEqual([...slim].filter(id => !earlier.has(id)), []);
  assert.deepEqual([...earlier].filter(id => !zk.has(id) && !slim.has(id)), []);
  // Both roots read each bridge's underlying token; every other resource is in exactly one root.
  assert.deepEqual(
    [...zk].filter(id => slim.has(id)).sort(),
    bridgeKeys.map(key => `external:${resourceId('bridge', key, 'underlying')}`).sort(),
  );
});

test("every contract of zk.money's root keeps the salt and the constructor arguments of oxide's earlier root", async () => {
  const zk = await rootIds(path.join(root, 'etherplan/deployment/main.ethp'));
  assert.ok(Object.keys(zk.contracts).length > 0);
  // The withdrawal executors pay the jar of the fees, which oxide's earlier root did not have, so only their
  // beneficiary, the third argument, differs.
  const executors = new Set(
    bridgeKeys.flatMap(key =>
      ['plainWithdrawalExecutor', 'stablecoinWithdrawalExecutor'].map(name => resourceId('bridge', key, name)),
    ),
  );
  const args = (id: string, list: unknown) =>
    executors.has(id) ? (list as unknown[]).map((arg, index) => (index === 2 ? null : arg)) : list;
  for (const [id, contract] of Object.entries(zk.contracts)) {
    const earlier = oxide.contracts[id];
    assert.ok(earlier, `${id} is not a contract of oxide's root`);
    assert.deepEqual(contract.saltDerivation, earlier.saltDerivation, `${id} salt derivation`);
    assert.equal(contract.salt, earlier.salt, `${id} salt`);
    assert.deepEqual(
      withListedPortals(args(id, contract.args)),
      withListedPortals(args(id, earlier.args)),
      `${id} arguments`,
    );
  }
});

test('the NameRegistry points at the controller only after the whitelist and the forwarding rows are written', async () => {
  const spec = await loadRoot(path.join(root, 'etherplan/deployment/main.ethp'));
  const after = spec.calls.find(call => call.id === 'module2_8_nameCore_k4_main_setRegistrationController')?.after ?? [];
  assert.ok(after.includes('call:module4_8_nameCore_k4_main_19_registrationFactory_k12_f44444444444_setRegistrationFactory'));
  assert.ok(after.includes('call:module2_13_forwardingRow_k11_row2abcdef0_configure'));
});

test('the forwarding table pays the jar of the fees, which pays the FeePool', async () => {
  const main = path.join(root, 'etherplan/deployment/main.ethp');
  const id = (name: string) => resourceId('fees', 'main', name);
  const fees = (inputs.fees as Record<string, Json>).main!;
  const feePool = { ref: `contracts.${id('feePool')}.address` };
  const spec = await loadRoot(main);
  const call = spec.calls.find(item => item.id === id('deployFeeJar'));
  assert.deepEqual(call?.args, [
    { ref: `externals.${id('feeAsset')}.address` },
    feePool,
    (2n ** 256n - 1n).toString(),
    '0x000000000000000000000000000000000000dEaD',
    { ref: `contracts.${id('feeJarThresholdSetter')}.address` },
    fees.feeJarSalt,
  ]);
  assert.equal(call?.check.address, fees.feeJar);
  assert.deepEqual(call?.before, { absent: true });
  assert.deepEqual(spec.contracts.find(item => item.id === id('feeJarThresholdSetter'))?.args?.slice(2), [
    { ref: `externals.${id('ethUsdFeed')}.address` },
    feePool,
    fees.feeJarTargetUsd,
  ]);
  // The setter writes its quote to the jar's releaser, unless the quote leaves nothing to write.
  const update = spec.calls.find(item => item.id === id('updateFeeJar'));
  assert.deepEqual(update?.args, [fees.feeJarReleaser]);
  assert.deepEqual(update?.after, [`call:${id('deployFeeJar')}`]);
  assert.deepEqual(update?.check, { function: 'canUpdate', args: [fees.feeJarReleaser], equals: false });
  // While the deployer measures the root's addresses, the releaser is unknown and the update waits.
  const measuring = await loadRoot(main, { fees: { main: { ...fees, feeJarReleaser: null } } });
  assert.ok(!measuring.calls.some(item => item.id === id('updateFeeJar')));
  assert.ok(measuring.calls.some(item => item.id === id('deployFeeJar')));
  // The table names the jar once the factory has created it, and each row's checks wait for the table to name it.
  const tableId = (name: string) => resourceId('forwardingTable', 'main', name);
  const setBeneficiary = spec.calls.find(item => item.id === tableId('setBeneficiary'));
  assert.deepEqual(setBeneficiary?.args, [fees.feeJar]);
  assert.ok(setBeneficiary?.after?.includes(`call:${id('deployFeeJar')}`));
  type RowCall = { after?: string[]; additionalChecks: { check: { function: string; equals: unknown[] } }[] };
  const row = spec.calls.find(item => item.id === 'module2_13_forwardingRow_k11_row0abcdef0_configure') as RowCall;
  const rowFor = row.additionalChecks.filter(item => item.check.function === 'rowFor');
  assert.ok(rowFor.length > 0);
  for (const item of rowFor) assert.equal(item.check.equals[1], fees.feeJar);
  assert.ok(row.after?.includes(`call:${tableId('setBeneficiary')}`));
});

test('a bridge without a ClaimFPC deploys no FPC funder, and its withdrawal executors still pay the jar', async () => {
  const fees = (inputs.fees as Record<string, Json>).main!;
  const bridges = inputs.bridges as Record<string, Json>;
  const spec = await loadRoot(path.join(root, 'etherplan/deployment/main.ethp'), {
    bridges: { ...bridges, susds: { ...bridges.susds, fpcBeneficiary: null } },
  });
  const contracts = new Set(spec.contracts.map(contract => contract.id));
  assert.ok(contracts.has(resourceId('bridge', 'dai', 'fpcFunder')));
  // Nothing in the root names the funder: its contract, its checks and its output are gone.
  assert.ok(!JSON.stringify(spec).includes(resourceId('bridge', 'susds', 'fpcFunder')));
  for (const name of ['plainWithdrawalExecutor', 'stablecoinWithdrawalExecutor'])
    assert.equal(spec.contracts.find(item => item.id === resourceId('bridge', 'susds', name))?.args?.[2], fees.feeJar);
});

test("each bridge's withdrawal executors pay the jar of the fees once the factory has created it", async () => {
  const fees = (inputs.fees as Record<string, Json>).main!;
  const spec = await loadRoot(path.join(root, 'etherplan/deployment/main.ethp'));
  for (const key of bridgeKeys)
    for (const name of ['plainWithdrawalExecutor', 'stablecoinWithdrawalExecutor']) {
      const executor = spec.contracts.find(item => item.id === resourceId('bridge', key, name));
      assert.equal(executor?.args?.[2], fees.feeJar, `${key} ${name}`);
      assert.ok(executor?.after?.includes(`call:${resourceId('fees', 'main', 'deployFeeJar')}`));
    }
});

// The root with a verified feature on name-core's table, which lists its factory on the dai row when `written`.
function withVerified(written: boolean) {
  const core = (inputs.nameCores as Record<string, Json>).main!;
  const zero = `0x${'0'.repeat(64)}`;
  return loadRoot(path.join(root, 'etherplan/deployment/main.ethp'), {
    verifiedFeatures: {
      verified: {
        mixer: 'oxide/v6-prod/fea-verified-v6',
        forwardingTable: core.forwardingTable,
        lastForwardingRow: core.lastForwardingRow,
        daiBridge: 'dai',
        daiUnderlying: (inputs.bridges as Record<string, Json>).dai!.underlyingAddress,
        sweepTip: '250000000000000000',
        beneficiaryFee: '7',
        written,
        depositSIPAFactoryCodeHash: zero,
        depositSIPAFactoryImplementationCodeHash: zero,
      },
    },
  });
}

test("a verified feature builds its factory on name-core's table and lists it on the dai row after name-core's rows", async () => {
  const core = (inputs.nameCores as Record<string, Json>).main!;
  const fees = (inputs.fees as Record<string, Json>).main!;
  const dai = (inputs.bridges as Record<string, Json>).dai!;
  const spec = await withVerified(true);
  const id = (name: string) => resourceId('verified', 'verified', name);
  const table = resourceId('forwardingTable', String(core.forwardingTable), 'forwardingTable');
  const factory = { ref: `contracts.${id('depositSIPAFactory')}.address` };
  const contract = spec.contracts.find(item => item.id === id('depositSIPAFactory'));
  assert.equal(contract?.name, 'VerifiedDepositSIPAFactory');
  assert.deepEqual(contract?.args, [{ ref: `contracts.${table}.address` }]);
  assert.deepEqual(contract?.createdCode?.map(child => [child.getter, child.createNonce]), [['IMPLEMENTATION', 1]]);
  const call = spec.calls.find(item => item.id === id('addFactory'));
  assert.equal(call?.target, table);
  assert.equal(call?.signerRole, 'nameOwner');
  assert.deepEqual(call?.args, [dai.underlyingAddress, [[factory, '7', '250000000000000000']]]);
  assert.ok(call?.after?.includes(`call:module2_13_forwardingRow_k11_${core.lastForwardingRow}_configure`));
  assert.ok(call?.after?.includes(`contract:${id('depositSIPAFactory')}`));
  assert.deepEqual(call?.check, {
    function: 'rowFor',
    args: [dai.underlyingAddress, factory],
    equals: [
      { ref: `externals.${resourceId('bridge', 'dai', 'portal')}.address` },
      fees.feeJar,
      '7',
      '250000000000000000',
    ],
  });
  assert.deepEqual(call?.before, {
    revert: { error: 'ForwardingTable__FactoryNotListed', args: [dai.underlyingAddress, factory] },
  });
});

test("a verified feature whose dai row lists its factory with the seed's fees deploys the factory and calls nothing", async () => {
  const spec = await withVerified(false);
  const id = (name: string) => resourceId('verified', 'verified', name);
  assert.ok(spec.contracts.some(item => item.id === id('depositSIPAFactory')));
  assert.ok(!JSON.stringify(spec).includes(id('addFactory')));
});
