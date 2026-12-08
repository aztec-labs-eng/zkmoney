import { hashJson, loadArtifacts, loadProject, prepareResources, transactionFor, type Plan } from 'etherplan';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { broadcasterSalt } from '../channel/derive_broadcaster_salt.js';
import { claimFpcPasswordHash } from '../bridge/derive_claim_fpc_address.js';
import { publicReleasePrefix } from '../composer/publish_deployment_manifest.js';
import { requirePlaygroundPlan } from '../deployment/check_playground_plan.js';
import { playgroundSeeds, playgroundSelection } from '../deployment/playground_recipe.js';
import { rootResources } from '../deployment/prepare_root_inputs.js';
import { parameterPath } from '../lib/aws_param_helpers.js';
import { oxideRoot, root } from '../lib/commands.js';
import { deployEnvironment } from '../lib/environment.js';
import { catalogPath } from '../lib/s3_catalog_store.js';
import { peripheryStateKey } from '../lib/targets.js';
import { etherplanMixer, unitScope } from '../lib/unit_id.js';
import { ethpvars } from '../names/common.js';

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

test('permanent targets retain their channel plan, catalog, AWS, and manifest namespaces', async t => {
  const main = path.join(root, 'etherplan/deployment');
  const declared = new Set([...readFileSync(path.join(main, 'variables.ethp'), 'utf8')
    .matchAll(/^variable "([A-Za-z0-9_]+)"/gm)].map(match => match[1]!));
  const channelOnly = Object.fromEntries(
    Object.entries(inputs).filter(([key]) => declared.has(key)).map(([key, value]) => [
      key, typeof value === 'object' ? {} : value,
    ]),
  );
  const directory = mkdtempSync(path.join(os.tmpdir(), 'periphery-parity-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const vars = path.join(directory, 'root.ethpvars');
  for (const [scope, target, tier, host, prefix, address, salt] of [
    ['v6-dev', 'dev', 'dev', 'cdn.dev.zk.money', 'oxide-poc/v6-dev/',
      '0xe00eeade5bd11fef8c4e636c4b6c8e2b867d9042', '0x1ffd8af1c8898bc8bb25fd7cd9480fa2e49172e6388e2ebdabc33c4710df402a'],
    ['devnext', 'devnext', 'dev', 'cdn.dev.zk.money', 'oxide-poc/devnext/',
      '0x3baf8157dbc12b19459b1168fa78cb203e219d71', '0x272e717e14838a72900bc8398573b5ed0ff6d1f8e95ac57a00766b27094ff3eb'],
    ['v6-staging', 'staging', 'staging', 'cdn.staging.zk.money', 'oxide/v6-staging/',
      '0x9236d4a72a4c872c1d1aafc3f5c07a255c472766', '0x304270ce627ecd94dc7bc0da66bf7271e1a30e7a9d4fcbe1a50f8bbbc3111624'],
    ['v6-prod', 'prod', 'prod', 'cdn.zk.money', 'oxide/v6-prod/',
      '0x5ece3b4ebe7137b1b6f92406de17d9816d585c1c', '0x025bdbfc09516718d61ad44a07a4274a0b391eafb4609d57c01ed19439744c70'],
  ] as const) {
    const destination = deployEnvironment(scope);
    assert.equal(destination.domain, host, scope);
    assert.equal(unitScope(destination.name, 'channel', 'chn-v6'), `${scope}/chn-v6`);
    assert.equal(broadcasterSalt(destination.name, 'chn-v6'), salt, scope);
    assert.equal(parameterPath(scope, undefined, 'RELEASE_BUCKET'), `/obsidion/${tier}/facts/oxide-periphery/${target}/records/bucket`);
    assert.equal(parameterPath(scope, undefined, 'AZTEC_NODE_URL'), `/obsidion/${tier}/oxide-periphery/${target}/deploy/AZTEC_NODE_URL`);
    assert.equal(peripheryStateKey(scope), `iac/envs/${target}/oxide-periphery/terraform.tfstate`);
    assert.equal(catalogPath(scope, 'deployments/entry/dep-v1/current.json'), `${prefix}deployments/entry/dep-v1/current.json`);
    assert.equal(`${publicReleasePrefix('6', scope, 'oxide-app')}/releases.json`, `manifest/v6/${scope}/apps/releases.json`);
    writeFileSync(vars, ethpvars({
      ...channelOnly,
      chainId: destination.chain.chainId,
      channels: { main: { mixer: etherplanMixer(destination.name, 'channel', 'chn-v6') } },
    }));
    const { spec, resources } = await rootResources(vars);
    const id = spec.modules?.instances.find(item => item.path[0] === 'channel')?.resources.contract?.operationExecutor;
    const contract = resources.find(item => item.id === id);
    assert.equal(contract?.kind, 'contract', scope);
    assert.equal(contract.address.toLowerCase(), address, scope);
  }
});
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

test('keyless plan check binds the scoped root, live owner and exact factory effect', async t => {
  const main = path.join(root, 'etherplan/deployment/main.ethp');
  const zero = '0x0000000000000000000000000000000000000000';
  const rows = ['dai', 'susds'];
  const fixtures = (name: string) => inputs[name] as Record<string, Json>;
  const bridgeSource = Object.fromEntries(
    rows.map(key => [
      key,
      {
        underlying: String(fixtures('bridges')[key]!.underlyingAddress),
        underlyingCodeHash: String(fixtures('bridges')[key]!.underlyingCodeHash),
      },
    ]),
  );
  const target = { destination: { scope: 'plyg-alpha' }, source: { deploymentId: 'dep-test', bridges: bridgeSource } };
  const rollupVersion = '679261766';
  const selection = playgroundSelection(target);
  const seeds = await playgroundSeeds(
    target,
    { rollupVersion, bridges: bridgeSource },
    await claimFpcPasswordHash('offline fixture'),
  );
  const scoped = (kind: Parameters<typeof etherplanMixer>[1], id: string) =>
    etherplanMixer(selection.environment, kind, id);
  const nameMixer = scoped('nameCore', selection.nameCore.id);
  const forwardingRows = Object.entries(fixtures('forwardingRows')).filter(([, row]) =>
    rows.includes(String(row.bridge)),
  );
  const owners = {
    portalOwner: '0x5555555555555555555555555555555555555555',
    nameOwner: '0x6666666666666666666666666666666666666666',
  };
  const spec = await loadRoot(main, {
    chainId: 11155111,
    rollupVersion,
    portalOwner: owners.portalOwner,
    bridges: Object.fromEntries(
      rows.map(key => [
        key,
        {
          ...fixtures('bridges')[key],
          mixer: scoped('bridge', selection.bridges[key]!),
          fpcBeneficiary: seeds.beneficiary,
        },
      ]),
    ),
    channels: { main: { mixer: scoped('channel', selection.channel) } },
    fees: {
      main: {
        ...fixtures('fees').main,
        ...seeds.fees.seed.pool,
        mixer: scoped('fees', selection.fees),
        fundedFpcBeneficiary: seeds.beneficiary,
        feeAssetAddress: seeds.fees.seed.feeAsset.address,
        feeAssetCodeHash: seeds.fees.seed.feeAsset.codeHash,
      },
    },
    migrationFeatures: {},
    nameRows: Object.fromEntries(
      rows.map(key => [
        key,
        {
          ...fixtures('nameRows')[key],
          mixer: nameMixer,
          constructorPortal: fixtures('bridges')[key]!.portal,
          owner: owners.nameOwner,
        },
      ]),
    ),
    nameCores: {
      main: {
        ...fixtures('nameCores').main,
        mixer: nameMixer,
        previousRegistrationController: zero,
        previousResolver: zero,
        lastForwardingRow: forwardingRows.at(-1)![0],
        feeTokenAddress: seeds.nameCore.seed.feeTokenAddress,
        feeTokenCodeHash: seeds.nameCore.seed.feeTokenCodeHash,
        registrationMin: seeds.nameCore.seed.registrationMin,
        registrationFee: seeds.nameCore.seed.registrationFee,
      },
    },
    forwardingRows: Object.fromEntries(
      forwardingRows.map(([key, row], index) => [key, { ...row, previous: forwardingRows[index - 1]?.[0] ?? null }]),
    ),
    forwardingTables: {
      main: {
        ...fixtures('forwardingTables').main,
        mixer: scoped('forwardingTable', selection.forwardingTables.main),
        owner: owners.nameOwner,
        previousBeneficiary: fixtures('forwardingTables').main!.initialBeneficiary,
      },
    },
    accounts: {
      main: {
        ...fixtures('accounts').main,
        mixer: scoped('accounts', selection.accounts),
        owner: owners.nameOwner,
        previousAccountMetadataRegistry: zero,
      },
    },
  });
  const { resources } = prepareResources(spec, null, await loadArtifacts(spec, main));
  assert.ok(resources.some(item => item.kind === 'call' && item.method === 'updateRegistrationController'));
  assert.equal(
    resources.filter(item => item.kind === 'call' && item.id.includes('forwardingRow') && item.method === 'addRow')
      .length,
    2,
  );
  const fees = spec.modules!.instances.find(instance => instance.path[0] === 'fees')!.resources.call!;
  const options: Parameters<typeof requirePlaygroundPlan>[1] = {
    resources,
    owners,
    feeJarDeploy: fees.deployFeeJar!,
    feeJarReleaser: fees.updateFeeJar!,
    liveOwner: async () => undefined,
  };
  const body = {
    formatVersion: 2,
    pipeline: { named: owners, deployers: ['0x7777777777777777777777777777777777777777'], owner: null },
    resources: resources.map(resource => ({
      ...resource,
      action: resource.kind === 'call' ? 'call' : resource.kind === 'contract' ? 'deploy' : 'verify',
      tx: resource.kind === 'external' ? undefined : transactionFor(resource),
    })),
  };
  const dryPlan = (candidate = body) => {
    const disk = JSON.parse(JSON.stringify(candidate));
    return { ...disk, planHash: hashJson(disk) } as Plan;
  };
  await requirePlaygroundPlan(dryPlan(), options);

  const feeJar = body.resources.find(item => item.id === fees.deployFeeJar)!;
  const sourcePortal = resources.find(item => item.kind === 'external' && item.id.endsWith('_portal'))!;
  assert.equal(sourcePortal.kind, 'external');
  for (const [name, change, expected] of [
    ['different factory target', { address: sourcePortal.address }, /differs from the playground recipe/],
    ['different constructor terms', { args: ['0x0'] }, /args differs from the playground recipe/],
    [
      'different encoded effects',
      { tx: { ...feeJar.tx, data: '0x' } },
      /transaction differs from the playground recipe/,
    ],
    ['different named role', { signerRole: 'nameOwner' }, /signerRole differs from the playground recipe/],
  ] as const) {
    await t.test(name, async () => {
      const changed = {
        ...body,
        resources: body.resources.map(item => (item === feeJar ? { ...item, ...change } : item)),
      };
      await assert.rejects(requirePlaygroundPlan(dryPlan(changed as typeof body), options), expected);
    });
  }
  await assert.rejects(
    requirePlaygroundPlan(
      dryPlan({
        ...body,
        resources: body.resources.slice(1),
      }),
      options,
    ),
    /complete recipe/,
  );
  await assert.rejects(
    requirePlaygroundPlan(
      dryPlan({
        ...body,
        pipeline: { ...body.pipeline, named: { ...owners, portalOwner: owners.nameOwner } },
      }),
      options,
    ),
    /does not pin the approved named signers/,
  );
  await assert.rejects(
    requirePlaygroundPlan(dryPlan(), {
      ...options,
      liveOwner: async () => sourcePortal.address,
    }),
    /live owner differs/,
  );

  const scopedCall = resources.find(item => item.kind === 'call' && item.ownerOnly)!;
  assert.equal(scopedCall.kind, 'call');
  const foreign = { ...scopedCall, targetId: sourcePortal.id, address: sourcePortal.address };
  const foreignPlan = {
    ...body,
    resources: body.resources.map(item =>
      item.id === foreign.id ? { ...foreign, action: 'call', tx: transactionFor(foreign) } : item,
    ),
  };
  await assert.rejects(
    requirePlaygroundPlan(dryPlan(foreignPlan), {
      ...options,
      resources: resources.map(item => (item.id === foreign.id ? foreign : item)),
    }),
    /outside the scoped deployment/,
  );
});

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
  const earlier = new Set(oxide.ids.map(item => item.id).filter(id => !redesigned(id)));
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
