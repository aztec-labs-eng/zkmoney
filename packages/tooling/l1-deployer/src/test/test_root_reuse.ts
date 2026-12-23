import { type Plan, createSchedule, graph, loadProject } from 'etherplan';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { requireRootPlan } from '../deployment/check_root_plan.js';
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
// So is the factory of the escrows that the executor's routes refund to.
const addedContracts = ['recoveryEscrowFactory'];
const redesigned = (id: string) =>
  [...factoryModules, ...addedModules].some(module =>
    new RegExp(`(^|:)module[0-9]+_${module.length}_${module}_`).test(id),
  ) || addedContracts.some(name => id.endsWith(`_${name}`));

// The logical ID that Etherplan gives a resource of a keyed module instance.
const resourceId = (module: string, key: string, name: string) =>
  `module2_${module.length}_${module}_k${key.length}_${key}_${name}`;

// The withdrawal gadgets of oxide's earlier root, which neither root has: the withdrawal executors, the stablecoin
// withdrawal subsidy and the pricing calls of each bridge, and the escrow features with the contracts they bind.
const withdrawalGadgets = [
  ...bridgeKeys.flatMap(key => [
    ...['plainWithdrawalExecutor', 'stablecoinWithdrawalExecutor'].map(
      name => `contract:${resourceId('bridge', key, name)}`,
    ),
    `contract:${resourceId('bridge', key, 'stablecoinWithdrawalSubsidy')}`,
    ...['setFlowPricing0', 'setFlowPricing1', 'setFlowPricing2', 'setFlowPricing3', 'setStablecoinPricing'].map(
      name => `call:${resourceId('bridge', key, name)}`,
    ),
  ]),
  ...oxide.ids
    .map(item => item.id)
    .filter(id => ['swap', 'across', 'cctp', 'sky'].some(name => id.includes(resourceId(name, name, '')))),
];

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

test("zk.money's root and oxide's slim root hold oxide's earlier root without its withdrawal gadgets, under its logical IDs", async () => {
  const zk = new Set((await rootIds(path.join(root, 'etherplan/deployment/main.ethp'))).ids);
  const slim = new Set((await rootIds(path.join(oxideRoot, 'etherplan/deployment/main.ethp'))).ids);
  const earlier = new Set(oxide.ids.map(item => item.id).filter(id => !redesigned(id)));
  // The only new resources are the Portals, which zk.money's root reads as externals.
  assert.deepEqual(
    [...zk].filter(id => !earlier.has(id)).sort(),
    bridgeKeys.map(key => `external:${resourceId('bridge', key, 'portal')}`).sort(),
  );
  assert.deepEqual([...slim].filter(id => !earlier.has(id)), []);
  assert.deepEqual([...earlier].filter(id => !zk.has(id) && !slim.has(id)).sort(), withdrawalGadgets.sort());
  // Both roots read each bridge's underlying token; every other resource is in exactly one root.
  assert.deepEqual(
    [...zk].filter(id => slim.has(id)).sort(),
    bridgeKeys.map(key => `external:${resourceId('bridge', key, 'underlying')}`).sort(),
  );
});

test("every contract of zk.money's root keeps the salt and the constructor arguments of oxide's earlier root", async () => {
  const zk = await rootIds(path.join(root, 'etherplan/deployment/main.ethp'));
  assert.ok(Object.keys(zk.contracts).length > 0);
  for (const [id, contract] of Object.entries(zk.contracts)) {
    const earlier = oxide.contracts[id];
    assert.ok(earlier, `${id} is not a contract of oxide's root`);
    assert.deepEqual(contract.saltDerivation, earlier.saltDerivation, `${id} salt derivation`);
    assert.equal(contract.salt, earlier.salt, `${id} salt`);
    assert.deepEqual(withListedPortals(contract.args), withListedPortals(earlier.args), `${id} arguments`);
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

test('the relay funder deposits for the funded FPC in the vault that the root verifies', async () => {
  const id = (name: string) => resourceId('fees', 'main', name);
  const fees = (inputs.fees as Record<string, Json>).main!;
  const spec = await loadRoot(path.join(root, 'etherplan/deployment/main.ethp'));
  // The root pins the code of aztec-relay's contracts, and the vault names the executor, the ledger and the rollup.
  for (const [name, at, codeHash] of [
    ['relayVault', fees.relayVaultAddress, fees.relayVaultCodeHash],
    ['relayExecutor', fees.relayExecutorAddress, fees.relayExecutorCodeHash],
    ['oxideWithdrawer', fees.oxideWithdrawerAddress, fees.oxideWithdrawerCodeHash],
  ] as const) {
    assert.equal(spec.externals[id(name)]?.address, at, name);
    assert.equal(spec.externals[id(name)]?.codeHash, codeHash, name);
  }
  assert.deepEqual(spec.externals[id('relayVault')]?.checks, {
    EXECUTOR: fees.relayExecutorAddress,
    LEDGER: fees.relayLedger,
    ROLLUP: fees.rollup,
  });
  const vault = { ref: `externals.${id('relayVault')}.address` };
  const funder = spec.contracts.find(item => item.id === id('relayFunderFeePool'));
  assert.deepEqual(funder?.args, [
    inputs.registryAddress,
    inputs.rollupVersion,
    vault,
    fees.fundedFpcBeneficiary,
    { ref: `contracts.${id('feePool')}.address` },
    fees.relayMinFundableBalance,
  ]);
  assert.ok(funder?.after?.includes(`external:${id('relayVault')}`));
  assert.deepEqual(funder?.checks?.RELAY_VAULT, vault);
  assert.equal(funder?.checks?.APP, fees.fundedFpcBeneficiary);
  // The owner appends the relay funder with its own terms.
  const append = spec.calls.find(item => item.id === id('appendRelayFunder'));
  assert.equal(append?.target, id('feePool'));
  assert.deepEqual(append?.args, [
    [
      { ref: `contracts.${id('relayFunderFeePool')}.address` },
      fees.relayIdleTimeout,
      fees.relayReserve,
      fees.relayActiveUntil,
      fees.relayAmountPerPeriod,
      fees.relayPeriod,
    ],
    0,
  ]);
  assert.deepEqual(append?.check, {
    function: 'isListed',
    args: [{ ref: `contracts.${id('relayFunderFeePool')}.address` }],
    equals: true,
  });
});

test('a plan that appends both funders of the fees appends the FPC funder first, and no append waits for the other', async () => {
  const id = (name: string) => resourceId('fees', 'main', name);
  // The root with the fees alone.
  const spec = await loadRoot(path.join(root, 'etherplan/deployment/main.ethp'), {
    bridges: {},
    channels: {},
    accounts: {},
    forwardingTables: {},
    nameCores: {},
    migrationFeatures: {},
    multistepFeatures: {},
    forwardingRows: {},
  });
  const nodes = graph(spec);
  // A later run can append one funder alone, and Etherplan refuses a completed call whose prerequisite is pending.
  for (const [append, funder] of [
    ['appendFpcFunder', 'fpcFunderFeePool'],
    ['appendRelayFunder', 'relayFunderFeePool'],
  ] as const) {
    assert.deepEqual(nodes.find(node => node.id === `call:${id(append)}`)?.dependencies, [
      `contract:${id('feePool')}`,
      `contract:${id(funder)}`,
    ]);
  }
  // The pipeline of a first deployment: every contract deploys and every call runs.
  const resources = nodes.map((node, index) => ({
    id: node.id,
    kind: node.kind,
    action:
      node.kind === 'external'
        ? ('reuse' as const)
        : node.kind === 'contract'
        ? ('deploy' as const)
        : ('call' as const),
    address: `0x${(index + 1).toString(16).padStart(40, '0')}` as const,
    dependencies: node.dependencies,
    signerRole: node.kind === 'call' ? node.item.signerRole : undefined,
  }));
  const { waves } = createSchedule({ resources }, [`0x${'d'.repeat(40)}`], {
    pipeline: true,
    parallel: false,
    named: { portalOwner: inputs.portalOwner as string },
  });
  const plan = (pipeline: typeof waves) =>
    ({ resources, modules: spec.modules, pipeline: { waves: pipeline } } as unknown as Plan);
  const evidence = { fees: { previous: null } };
  requireRootPlan(plan(waves), evidence);
  // The same pipeline with each append in the place of the other.
  const [fpc, relay] = [`call:${id('appendFpcFunder')}`, `call:${id('appendRelayFunder')}`];
  const other = (call: string) => (call === fpc ? relay : call === relay ? fpc : call);
  const swapped = waves.map(wave => ({
    ...wave,
    signerGroups: wave.signerGroups?.map(group => ({
      ...group,
      actions: group.actions.map(action => ({ ...action, id: other(action.id) })),
    })),
  }));
  assert.throws(
    () => requireRootPlan(plan(swapped as typeof waves), evidence),
    /fees\[main\]: the plan does not append the FPC funder before the relay funder/,
  );
});

test('a bridge without a ClaimFPC deploys no FPC funder', async () => {
  const bridges = inputs.bridges as Record<string, Json>;
  const spec = await loadRoot(path.join(root, 'etherplan/deployment/main.ethp'), {
    bridges: { ...bridges, susds: { ...bridges.susds, fpcBeneficiary: null } },
  });
  const contracts = new Set(spec.contracts.map(contract => contract.id));
  assert.ok(contracts.has(resourceId('bridge', 'dai', 'fpcFunder')));
  // Nothing in the root names the funder: its contract, its checks and its output are gone.
  assert.ok(!JSON.stringify(spec).includes(resourceId('bridge', 'susds', 'fpcFunder')));
});
