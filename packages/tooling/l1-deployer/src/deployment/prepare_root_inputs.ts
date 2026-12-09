import { type ParsedSpec, type PreparedResource, loadArtifacts, loadProject, prepareResources } from 'etherplan';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { type Hex, createPublicClient, http, keccak256 } from 'viem';

import { type BridgesFile, oxideDeployment, peripheryBridgesFile } from '../bridge/bridges_file.js';
import { type RootCommon, bridgeInputs } from '../bridge/prepare_bridge_inputs.js';
import { channelUnit } from '../channel/channel_record.js';
import type { FeaturePins } from '../feature/feature_pins.js';
import { featureInputs } from '../feature/prepare_feature_inputs.js';
import { feesInputs, feesJar } from '../fees/fees.js';
import { forwardingTableInputs } from '../forwarding_table/forwarding_table.js';
import {
  address,
  cleanCommit,
  l1Artifacts,
  parseJson,
  record,
  requireIgnoredOutput,
  requireValue,
  root,
  run,
  stringField,
} from '../lib/commands.js';
import { environmentChain, environmentName } from '../lib/environment.js';
import { l1Rpc, registryL2, requirePlaygroundNodeL2 } from '../lib/l2.js';
import { playgroundPeriphery } from '../lib/periphery_context.js';
import { bucketPattern } from '../lib/release_schema.js';
import { sha256 } from '../lib/s3_catalog_store.js';
import { type UnitKind, etherplanMixer, parseUnitId } from '../lib/unit_id.js';
import { readCurrent, s3Store } from '../lib/unit_record.js';
import { accountsInputs, accountsInputsFor } from '../names/accounts.js';
import { ethpvars, liveCall, liveCodeHash, writeJson } from '../names/common.js';
import { nameCoreInputs } from '../names/name_core.js';
import { prepareOwnerCallInputs } from './owner_call_inputs.js';
import {
  playgroundBridgeSeed,
  playgroundPlanInputs,
  playgroundSeeds,
  playgroundSelection,
  requirePlaygroundSourceAuthority,
} from './playground_recipe.js';
import { readRootUnfinishedPlan } from './root_result.js';

function selectedIds(value: unknown, kind: UnitKind): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record(value ?? {}, `${kind} selection`))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, id]) => {
        requireValue(/^[a-z0-9]{1,12}$/.test(key), `invalid ${kind} key ${key}`);
        return [key, parseUnitId(kind, id)];
      }),
  );
}

// A root deploys the gadgets of the bridges that one deployment of Oxide's bridges file lists, and the app units that
// serve them. `oxideDeployment` is that deployment's ID in the bridges file, and `bridgeFactory` the factory that the
// published bytes of Oxide's bridge seeds name.
export function rootSelection(selectionValue: unknown) {
  const selection = record(selectionValue, 'root selection');
  const allowed = [
    'environment',
    'oxideDeployment',
    'bridgeFactory',
    'bridges',
    'channel',
    'accounts',
    'forwardingTables',
    'nameCore',
    'features',
    'fees',
  ];
  requireValue(
    Object.keys(selection).every(key => allowed.includes(key)),
    'root selection has unknown fields',
  );
  const environment = stringField(selection.environment, 'environment', environmentName);
  const oxideDeploymentId = parseUnitId('entry', selection.oxideDeployment, 'Oxide deployment ID');
  const factoryId = parseUnitId('bridgeFactory', selection.bridgeFactory);
  const bridgeIds = selectedIds(selection.bridges, 'bridge');
  const tableIds = selectedIds(selection.forwardingTables, 'forwardingTable');
  const featureIds = selectedIds(selection.features, 'feature');
  const channelId = selection.channel == null ? null : parseUnitId('channel', selection.channel);
  const accountsId = selection.accounts == null ? null : parseUnitId('accounts', selection.accounts);
  const feesId = parseUnitId('fees', selection.fees);
  const core = selection.nameCore == null ? null : record(selection.nameCore, 'name-core selection');
  const coreId = core ? parseUnitId('nameCore', core.id) : null;
  const ids = [
    ...Object.values(bridgeIds),
    ...Object.values(tableIds),
    ...Object.values(featureIds),
    channelId,
    accountsId,
    feesId,
    coreId,
  ].filter(id => id !== null);
  requireValue(new Set(ids).size === ids.length, 'the root selects the same unit ID twice');
  requireValue(Object.keys(bridgeIds).length > 0, 'the root needs a bridge');
  return {
    selection,
    environment,
    oxideDeploymentId,
    factoryId,
    bridgeIds,
    tableIds,
    featureIds,
    channelId,
    accountsId,
    feesId,
    core,
    coreId,
  };
}

// The bridges file that a run reads, from its saved copy when the bindings name one. Every later step of a run reads
// the copy that prepare_root_bindings saved, so the plan and the apply use the same bytes.
export function rootBridgesFile(environment: string, bindings?: Record<string, unknown>): BridgesFile {
  return peripheryBridgesFile(environment, bindings?.bridgesFile ? record(bindings.bridgesFile, 'bridges file binding') : undefined);
}

// The values that every module of the root shares: the environment's L1 and Registry, and the L2, the Portal owner
// and the bridges of the selected deployment of the bridges file, checked against the live chain.
export async function rootCommonInputs(selected: ReturnType<typeof rootSelection>, file: BridgesFile) {
  const { environment, oxideDeploymentId, bridgeIds, factoryId } = selected;
  const playground = playgroundPeriphery(environment);
  if (playground) {
    const { source } = playground;
    requireValue(
      file.sha256 === source.snapshot.sha256 &&
        file.url === source.bridgeManifestUrl &&
        isDeepStrictEqual(selected.selection, playgroundSelection(playground)),
      'root selection does not match the pinned playground source',
    );
  }
  const chain = environmentChain(environment);
  const deployment = oxideDeployment(file, oxideDeploymentId);
  requireValue(deployment.chainId === chain.chainId, `${oxideDeploymentId} is on another L1 than ${environment}`);
  const bridges = Object.fromEntries(
    Object.entries(bridgeIds).map(([key, id]) => {
      const bridge = deployment.bridges[key];
      const sourceId = playground?.source.bridges[key]?.bridgeId ?? id;
      requireValue(
        bridge && bridge.bridgeId === sourceId,
        `${oxideDeploymentId} has no bridge ${sourceId} under key ${key}`,
      );
      return [key, bridge];
    }),
  );
  const rpc = l1Rpc(environment);
  requireValue(
    run('cast', ['chain-id', '--rpc-url', rpc]).stdout.trim() === String(chain.chainId),
    'L1 chain ID differs from the environment',
  );
  requireValue(
    run('cast', ['block', '0', '--field', 'hash', '--rpc-url', rpc]).stdout.trim().toLowerCase() ===
      chain.genesisHash.toLowerCase(),
    'L1 genesis differs from the environment',
  );
  requireValue(
    liveCodeHash(chain.registryAddress, rpc).toLowerCase() === chain.registryCodeHash.toLowerCase(),
    'Aztec Registry code hash differs from the environment',
  );
  const l2 = registryL2(chain.registryAddress, deployment.rollupVersion, rpc);
  const approval =
    playground && requirePlaygroundSourceAuthority(deployment, playground.source.contractDeployments, rpc);
  const portalOwner = approval?.owner ?? rootPortalOwner(deployment.portalOwner);
  if (approval) {
    for (const bridge of Object.values(bridges)) {
      const seed = playgroundBridgeSeed(bridge, l2.rollupVersion, factoryId, approval.caps).deployment;
      requireValue(
        liveCodeHash(bridge.portal, rpc).toLowerCase() === bridge.portalCodeHash.toLowerCase(),
        `Portal ${bridge.portal} code differs from the bridge snapshot`,
      );
      const predicted = liveCall(
        rpc,
        deployment.portalFactory,
        'predictPortalAddress(address,(uint128,uint256,uint256))(address)',
        [bridge.underlying, `(${seed.txAmountCap},${seed.rate},${seed.globalLimit})`],
      );
      requireValue(
        predicted.toLowerCase() === bridge.portal.toLowerCase(),
        `Portal ${bridge.portal} is not the approved factory's Portal for ${bridge.key} and the recipe caps`,
      );
      for (const [signature, expected] of [
        ['REGISTRY()(address)', chain.registryAddress],
        ['ROLLUP()(address)', l2.rollup],
        ['INBOX()(address)', l2.inbox],
        ['OUTBOX()(address)', l2.outbox],
        ['ROLLUP_VERSION()(uint256)', l2.rollupVersion],
        ['UNDERLYING()(address)', bridge.underlying],
        ['L2_TOKEN()(bytes32)', bridge.l2Token],
      ] as const) {
        requireValue(liveCall(rpc, bridge.portal, signature).split(' ')[0]?.toLowerCase() === expected.toLowerCase(),
          `Portal ${bridge.portal} ${signature} differs from the Registry rollup`);
      }
    }
    await requirePlaygroundNodeL2(environment, l2);
  }
  const common: RootCommon = {
    chainId: chain.chainId,
    registryAddress: chain.registryAddress,
    registryCodeHash: chain.registryCodeHash,
    rollupVersion: l2.rollupVersion,
    rollup: l2.rollup,
    portalOwner,
  };
  return { common, chain, deployment, bridges, approval };
}

// The Portal owner as the environment's PORTAL_OWNER param writes it. Oxide's bridge factory recorded the param as
// written and Oxide's root passed that on, so its case is part of the inputs hash of every contract it owns.
export function rootPortalOwner(listed: string): string {
  const owner = stringField(process.env.PORTAL_OWNER, 'PORTAL_OWNER', address);
  requireValue(
    owner.toLowerCase() === listed.toLowerCase(),
    `PORTAL_OWNER ${owner} is not the bridges file's Portal owner ${listed}`,
  );
  return owner;
}

// The root variables of the shared values. The root reads the L2 as its rollup version; the Rollup is evidence.
export function commonVariables(common: RootCommon) {
  const { rollup: _rollup, ...variables } = common;
  return variables;
}

// The runtime hash of the OperationExecutor that the channel module deploys. Its runtime has no immutables.
export function operationExecutorRuntimeHash(): string {
  const artifact = record(
    parseJson(
      readFileSync(
        path.join(l1Artifacts, 'OperationExecutor.sol/OperationExecutor.json'),
      ),
      'OperationExecutor artifact',
    ),
    'OperationExecutor artifact',
  );
  const deployed = record(artifact.deployedBytecode, 'OperationExecutor runtime');
  requireValue(
    Object.keys(record(deployed.immutableReferences ?? {}, 'OperationExecutor immutables')).length === 0,
    'OperationExecutor runtime has immutables',
  );
  return keccak256(stringField(deployed.object, 'OperationExecutor runtime', /^0x(?:[a-fA-F0-9]{2})+$/) as Hex);
}

export async function rootResources(varFile: string) {
  const file = path.join(root, 'etherplan/deployment/main.ethp');
  const { spec } = await loadProject(file, { workspace: 'default', varFiles: [varFile] });
  return { spec, resources: prepareResources(spec, null, await loadArtifacts(spec, file)).resources };
}

// Selection contains IDs and keys. Bindings contain the bridges file that the run read, the feature and name-core pin
// results, the address of each forwarding table, and the addresses of the fee-jar setter and the FeePool.
export async function rootInputs(selectionValue: unknown, bindingsValue: unknown, bucket: string) {
  const parsed = rootSelection(selectionValue);
  const {
    selection,
    environment,
    factoryId,
    bridgeIds,
    tableIds,
    featureIds,
    channelId,
    accountsId,
    feesId,
    core,
    coreId,
  } = parsed;
  const bindings = record(bindingsValue, 'root bindings');
  const featurePins = record(bindings.features ?? {}, 'feature pins');
  requireValue(
    Object.keys(featurePins).every(key => key in featureIds),
    'pins name an unselected feature',
  );
  requireValue(bucketPattern.test(bucket), 'invalid records bucket');
  const store = s3Store(bucket, environment);
  const file = rootBridgesFile(environment, bindings);
  const root = await rootCommonInputs(parsed, file);
  const { common } = root;
  const playground = playgroundPeriphery(environment);
  const planInputs = playground && playgroundPlanInputs(environment);
  const seeds =
    playground && planInputs &&
    (await playgroundSeeds(
      playground,
      root.deployment,
      planInputs.commitment,
    ));
  // The bridges' withdrawal executors pay the jar of the fees, as the forwarding tables do.
  const { jar } = feesJar(environment, feesId, common, seeds?.fees);
  const bridges: Record<string, Awaited<ReturnType<typeof bridgeInputs>>> = {};
  for (const [key, id] of Object.entries(bridgeIds)) {
    const oxide = root.bridges[key]!;
    bridges[key] = await bridgeInputs(
      environment,
      id,
      factoryId,
      common,
      oxide,
      store,
      jar,
      root.approval ? playgroundBridgeSeed(oxide, common.rollupVersion, factoryId, root.approval.caps) : undefined,
      seeds?.claimFpc,
      seeds?.beneficiary,
    );
  }
  const operationExecutorCodeHash = operationExecutorRuntimeHash();
  const previousChannel = channelId ? readCurrent(store, channelUnit, channelId) : undefined;
  if (previousChannel)
    requireValue(
      previousChannel.record.rollupVersion === common.rollupVersion &&
        previousChannel.record.rollup.toLowerCase() === common.rollup.toLowerCase() &&
        previousChannel.record.executor.codeHash === operationExecutorCodeHash,
      `L2 and executor code are fixed for channel ${channelId}`,
    );
  const accounts = accountsId
    ? planInputs
      ? await accountsInputsFor(store, environment, accountsId, planInputs.nameOwner, planInputs.domainOwner, cleanCommit())
      : await accountsInputs(bucket, environment, accountsId)
    : null;
  requireValue(Object.keys(tableIds).length === 0 || accounts, 'forwarding tables need selected accounts');
  const measuredFees = bindings.fees == null ? undefined : record(bindings.fees, 'fees addresses');
  const fees = await feesInputs(
    environment,
    feesId,
    common,
    store,
    measuredFees && {
      thresholdSetter: stringField(measuredFees.thresholdSetter, 'fee-jar setter address', address),
      feePool: stringField(measuredFees.feePool, 'FeePool address', address),
    },
    seeds?.fees,
    seeds?.beneficiary,
  );
  const tables = Object.fromEntries(
    Object.entries(tableIds).map(([key, id]) => [
      key,
      forwardingTableInputs(
        environment,
        id,
        accounts!.variables.accounts.main.owner,
        common.rollupVersion,
        bridges,
        store,
        jar,
        seeds?.forwardingTable,
      ),
    ]),
  );
  let names: Awaited<ReturnType<typeof nameCoreInputs>> | null = null;
  if (core) {
    const tableKey = stringField(core.forwardingTable, 'name-core forwarding-table key');
    requireValue(
      accounts && channelId && tables[tableKey],
      'name-core needs selected accounts, channel and forwarding table',
    );
    const nameCorePins = record(bindings.nameCores ?? {}, 'name-core pins');
    const tableAddresses = record(bindings.forwardingTables ?? {}, 'forwarding-table addresses');
    names = await nameCoreInputs(
      environment,
      coreId!,
      tableKey,
      accounts,
      tables[tableKey],
      bridges,
      store,
      tableAddresses[tableKey] === undefined
        ? undefined
        : {
            pins: record(nameCorePins.main ?? {}, 'name-core pins') as FeaturePins,
            forwardingTable: stringField(tableAddresses[tableKey], 'forwarding-table address', address),
            depositSubsidies: Object.fromEntries(
              Object.entries(record(bindings.depositSubsidies, 'deposit-subsidy addresses')).map(([key, at]) => [
                key,
                stringField(at, `row ${key} deposit-subsidy address`, address),
              ]),
            ),
          },
      seeds?.nameCore,
    );
    bridges[names.variables.feeTokenBridge]!.variables.fpcInputToken = names.variables.feeTokenAddress;
  }
  const variables: Record<string, unknown> = {
    ...commonVariables(common),
    operationExecutorCodeHash,
    bridges: Object.fromEntries(Object.entries(bridges).map(([key, bridge]) => [key, bridge.variables])),
    channels: channelId ? { main: { mixer: etherplanMixer(environment, 'channel', channelId) } } : {},
    accounts: accounts?.variables.accounts ?? {},
    forwardingTables: Object.fromEntries(Object.entries(tables).map(([key, table]) => [key, table.variables])),
    forwardingRows: names?.forwardingRows ?? {},
    nameCores: names ? { main: names.variables } : {},
    nameRows: names?.nameRows ?? {},
    acrossFeatures: {},
    cctpFeatures: {},
    swapFeatures: {},
    migrationFeatures: {},
    multistepFeatures: {},
    skyFeatures: {},
    fees: { main: fees.variables },
  };
  const features: Record<string, ReturnType<typeof featureInputs>> = {};
  for (const [key, id] of Object.entries(featureIds)) {
    const pins = record(featurePins[key] ?? {}, `pins of feature ${key}`) as FeaturePins;
    const feature = featureInputs(environment, id, bridges, common, operationExecutorCodeHash, pins, store);
    const group = variables[`${feature.project}Features`] as Record<string, unknown>;
    requireValue(
      feature.project === 'migration' || Object.keys(group).length === 0,
      `the root selects more than one ${feature.project} feature`,
    );
    group[key] = feature.variables;
    features[key] = feature;
  }
  return {
    variables,
    common,
    features,
    evidence: {
      environment,
      selection,
      externalBindings: bindings,
      root: {
        owner: common.portalOwner,
        chainId: common.chainId,
        genesisHash: root.chain.genesisHash,
        rollupVersion: common.rollupVersion,
        rollup: common.rollup,
      },
      bridgesFile: { url: file.url, sha256: file.sha256, deploymentId: root.deployment.deploymentId },
      ...(seeds && { claimFpc: { fpcBeneficiary: seeds.beneficiary, fpcBeneficiarySalt: seeds.claimFpc.salt } }),
      bridges: Object.fromEntries(Object.entries(bridges).map(([key, bridge]) => [key, bridge.evidence])),
      channel: channelId ? { id: channelId, previous: previousChannel?.ref ?? null } : null,
      accounts: accounts ? { selection: accounts.selection, pins: accounts.pins, calls: accounts.calls } : null,
      forwardingTables: Object.fromEntries(Object.entries(tables).map(([key, table]) => [key, table.evidence])),
      forwardingRows: variables.forwardingRows,
      nameCore: names?.evidence ?? null,
      fees: fees.evidence,
      features: Object.fromEntries(Object.entries(features).map(([key, feature]) => [key, feature.evidence])),
    },
  };
}

// The address of one contract in each instance of a root module, by module key: the forwarding table, at which
// name-core reads the rows that its factories need, the deposit subsidy of each name row, which keeps its recorded
// config and ceilings only while its address is the recorded one, and the fee-jar setter and the FeePool of the fees,
// which give the jar's releaser.
export function moduleContractAddresses(
  spec: ParsedSpec,
  resources: PreparedResource[],
  module: 'forwardingTable' | 'nameRow' | 'fees',
  contract: string,
): Record<string, string> {
  const addresses: Record<string, string> = {};
  for (const instance of spec.modules!.instances) {
    if (instance.path[0] !== module || instance.path.length !== 2) continue;
    const id = instance.resources.contract?.[contract];
    const resource = resources.find(item => item.id === id);
    requireValue(resource?.kind === 'contract', `missing ${module} contract ${contract}`);
    addresses[(instance.path[1] as { key: string }).key] = resource.address.toLowerCase();
  }
  return addresses;
}

// Requires a runtime pin for each pinned contract of one module instance, which the spec deploys exactly as the pin
// measured.
function requireModulePins(
  spec: Awaited<ReturnType<typeof rootResources>>['spec'],
  resources: Awaited<ReturnType<typeof rootResources>>['resources'],
  module: string,
  key: string,
  pins: FeaturePins,
  what: string,
): void {
  const instance = spec.modules?.instances.find(
    item =>
      item.path.length === 2 && item.path[0] === module && typeof item.path[1] === 'object' && item.path[1].key === key,
  );
  requireValue(instance, `missing module ${module}[${key}]`);
  const owned = Object.entries(instance.resources.contract ?? {}).map(([name, id]) => ({
    name,
    resource: resources.find(item => item.id === id),
  }));
  const pinned = owned.filter(
    item => item.resource?.kind === 'contract' && item.resource.creationProofMode === 'pinned-runtime',
  );
  requireValue(pinned.length === Object.keys(pins).length, `${what} has missing or extra runtime pins`);
  for (const { name, resource } of pinned) {
    const pin = pins[name];
    requireValue(pin && resource?.kind === 'contract', `missing runtime pin ${what}.${name}`);
    requireValue(
      resource.address.toLowerCase() === pin.address.toLowerCase() &&
        resource.salt?.toLowerCase() === pin.salt.toLowerCase() &&
        resource.initcodeHash?.toLowerCase() === pin.initcodeHash.toLowerCase() &&
        resource.expectedCodeHash?.toLowerCase() === pin.codeHash.toLowerCase(),
      `${what}.${name} differs from its pin calculation`,
    );
    requireValue(
      resource.createdCode?.length === pin.created.length &&
        pin.created.every((child, index) => {
          const actual = resource.createdCode![index]!;
          return (
            actual.getter === child.getter &&
            actual.createNonce === child.createNonce &&
            actual.address.toLowerCase() === child.address.toLowerCase() &&
            actual.codeHash.toLowerCase() === child.codeHash.toLowerCase()
          );
        }),
      `${what}.${name} child pins differ`,
    );
  }
}

// prepare_root_inputs SELECTION_JSON BINDINGS_JSON OUTPUT_DIR RELEASES_BUCKET
export async function prepareRootInputs(args: string[]): Promise<void> {
  const [selectionFile, bindingsFile, directory, bucket, ...extra] = args;
  requireValue(
    selectionFile && bindingsFile && directory && bucket && extra.length === 0,
    'usage: prepare_root_inputs SELECTION_JSON BINDINGS_JSON OUTPUT_DIR RELEASES_BUCKET',
  );
  const sourceCommit = cleanCommit();
  const out = requireIgnoredOutput(directory, 'root input directory');
  const prepared = await rootInputs(
    parseJson(readFileSync(selectionFile), 'root selection'),
    parseJson(readFileSync(bindingsFile), 'root bindings'),
    bucket,
  );
  mkdirSync(out, { recursive: true });
  const temporary = mkdtempSync(path.join(out, '.prepare-'));
  let contents = ethpvars(prepared.variables);
  try {
    const vars = path.join(temporary, 'root.ethpvars');
    writeFileSync(vars, contents, { mode: 0o600 });
    let { spec, resources } = await rootResources(vars);
    const unfinished = await readRootUnfinishedPlan(String(prepared.evidence.environment), {
      id: prepared.common.chainId,
      genesisHash: prepared.evidence.root.genesisHash as Hex,
    });
    requireValue(
      !playgroundPeriphery(prepared.evidence.environment) || !unfinished,
      'playground dry planning cannot resume an unfinished plan',
    );
    await prepareOwnerCallInputs(
      prepared.variables,
      spec,
      resources,
      createPublicClient({ transport: http(l1Rpc(prepared.evidence.environment)) }),
      unfinished,
    );
    contents = ethpvars(prepared.variables);
    writeFileSync(vars, contents, { mode: 0o600 });
    ({ spec, resources } = await rootResources(vars));
    for (const [key, feature] of Object.entries(prepared.features))
      requireModulePins(spec, resources, feature.project, key, feature.evidence.pins, `feature ${key}`);
    // The fee jar's releaser was found for the setter and the FeePool that the root deploys.
    const measured = prepared.evidence.fees.measured;
    requireValue(
      prepared.evidence.fees.releaser !== null &&
        measured !== null &&
        measured.thresholdSetter.toLowerCase() === moduleContractAddresses(spec, resources, 'fees', 'feeJarThresholdSetter').main &&
        measured.feePool.toLowerCase() === moduleContractAddresses(spec, resources, 'fees', 'feePool').main,
      "the fee jar's releaser was found for other addresses than the root deploys",
    );
    if (prepared.evidence.nameCore)
      requireModulePins(
        spec,
        resources,
        'nameCore',
        'main',
        record(record(prepared.evidence.externalBindings.nameCores ?? {}, 'name-core pins').main ?? {}, 'name-core pins') as FeaturePins,
        'name-core',
      );
    writeFileSync(path.join(out, 'root.ethpvars'), contents, { mode: 0o600 });
    writeJson(path.join(out, 'inputs.json'), {
      ...prepared.evidence,
      sourceCommit,
      varFile: path.join(out, 'root.ethpvars'),
      ...(playgroundPeriphery(prepared.evidence.environment) ? { varFileSha256: sha256(Buffer.from(contents)) } : {}),
    });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  console.log(
    JSON.stringify({ varFile: path.join(out, 'root.ethpvars'), evidenceFile: path.join(out, 'inputs.json') }),
  );
}
