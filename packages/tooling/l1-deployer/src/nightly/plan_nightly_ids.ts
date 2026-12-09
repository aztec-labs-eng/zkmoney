import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Hex, encodeDeployData, getContractAddress, keccak256, stringToHex } from 'viem';

import { bridgesFileUrl, oxideDeployment, readBridgesFile } from '../bridge/bridges_file.js';
import { create2Factory, readArtifact } from '../bridge/withdrawal_executor_pins.js';
import { entryUnit } from '../composer/compose_deployment.js';
import { publicReleasePrefix, readPublic } from '../composer/publish_deployment_manifest.js';
import { readFeatureSeedFile } from '../feature/feature_seed.js';
import { type FeesSeed, readFeesSeed } from '../fees/fees.js';
import { readForwardingTable, readForwardingTableSeed } from '../forwarding_table/forwarding_table.js';
import { broadcasterArtifact, parseJson, record, requireValue, run, stringField } from '../lib/commands.js';
import { deployEnvironment } from '../lib/environment.js';
import { targetDocument } from '../lib/targets.js';
import { etherplanMixer, maxUnitIdLength, parseUnitId, unitIdPattern } from '../lib/unit_id.js';
import { type Store, canonicalSha256, readCurrent, s3Store } from '../lib/unit_record.js';
import { readAccountsSeed } from '../names/accounts.js';
import { domainOwner, nameOwner, resolverOperator } from '../names/common.js';
import { readNameCore, readNameCoreSeed } from '../names/name_core.js';
import { rowKeyPattern } from '../names/row_bridges.js';
import { type SweepFees, type TypeFees, rowTypeFees, sweepFeeRows } from '../names/table_rows.js';

// The nightly deployment of a target: the features of its app, from oxidePeriphery.nightly in targets/<target>.json. The target sets sharedSeeds, so an ID <seed>-<label> reads <seed>.json.
export type NightlyConfig = { features: string[] };

// Oxide's current deployment, as its bridges/current.json and bridges file give it. Each bridge has its ID, its
// underlying token and its Portal.
export type OxideSide = {
  deploymentId: string;
  rollupVersion: string;
  portalOwner: string;
  bridges: Record<string, { id: string; token: string; portal: string }>;
};

// Everything one night fixes its units to.
export type NightlyInputs = {
  chain: { chainId: number; genesisHash: string };
  oxide: OxideSide;
  nameOwner: string;
  domainOwner: string;
  operator: string;
  accountsSeedSha256: string | null;
  // By feature key. A role names a row key.
  features: Record<string, { project: string; bridges: Record<string, string> }>;
  beneficiaryRow: string;
  sweepFees: SweepFees;
  fees: FeesSeed;
  // The initcode digests of the OperationExecutor and the ForwardingTable, and the Broadcaster's class ID.
  code: { operationExecutor: string; forwardingTable: string; broadcasterClassId: string };
};

// The app deployment that the target's app manifest names now: its accounts, its bridges by row key, its features,
// its name-core, its forwarding table, and the rows that the name-core wrote on the table by token (null when its
// record lists none). The table's `codeMatches` says whether this build's initcode gives the table's address.
export type CurrentDeployment = {
  id: string;
  accounts: string;
  bridges: Record<string, string>;
  features: string[];
  nameCore: string;
  forwardingTable: { id: string; owner: string; rollupVersion: string; beneficiaryRow: string; codeMatches: boolean };
  tableRows: Record<string, { portal: string; fees: TypeFees }> | null;
};

export type NightlyPlan = {
  bridgeIds: Record<string, string>;
  channelId: string;
  accountsId: string;
  nameCoreId: string;
  operatorId: string;
  feesId: string;
  featureIds: Record<string, string>;
  forwardingTableId: string;
  deploymentId: string;
  relayerId: string;
  // The Portal that the relayer and the wallet pin: that of the first bridge key of Oxide's deployment, in sorted order.
  portal: string;
};

export function parseNightlyConfig(value: unknown, what: string): NightlyConfig {
  const config = record(value, what);
  const unknown = Object.keys(config).filter(key => key !== 'features');
  requireValue(unknown.length === 0, `${what} has unknown fields: ${unknown.join(', ')}`);
  const features = config.features ?? [];
  requireValue(
    Array.isArray(features) && features.every(key => typeof key === 'string' && rowKeyPattern.test(key)),
    `${what}.features must be a list of feature keys`,
  );
  requireValue(new Set(features).size === features.length, `${what}.features lists a key twice`);
  return { features: [...(features as string[])].sort() };
}

// <seed>-<the first 8 hex characters of the SHA-256 of the unit's fixed inputs>.
function hashedId(seed: string, inputs: unknown): string {
  const id = `${seed}-${canonicalSha256(inputs).slice(0, 8)}`;
  requireValue(unitIdPattern.test(id) && id.length <= maxUnitIdLength, `${id} is not a valid unit ID`);
  return id;
}

type PlannedRow = { bridge: string; token: string; portal: string; fees: TypeFees };

// The table is append-only: a token it lists keeps its Portal, and a SIPA factory it lists keeps its fees. The
// factories stay the same only while name-core keeps its ID.
function appendsTo(
  listed: CurrentDeployment['tableRows'],
  rows: Record<string, PlannedRow>,
  sameFactories: boolean,
): boolean {
  if (listed === null) return false;
  return Object.values(rows).every(row => {
    const live = listed[row.token];
    if (!live) return true;
    if (live.portal !== row.portal) return false;
    if (!sameFactories) return true;
    return Object.entries(row.fees).every(([type, fees]) => {
      const before = live.fees[type as keyof TypeFees];
      return !before || canonicalSha256(before) === canonicalSha256(fees);
    });
  });
}

// Chooses the unit IDs of one night. Oxide's deployment and bridges are given; the bridges of the run are the rows of
// the name-core seed. Each zk.money unit's ID is its seed name and a digest of its fixed inputs:
// - chn: the L1, the L2, the OperationExecutor's initcode and the Broadcaster's class ID.
// - fea-<key>: the L1, the L2, the project and the bridge of each role.
// - acc: the L1, the name owner, the domain owner and the accounts seed when it adopts contracts.
// - nc: its accounts and its initial beneficiary, the name owner.
// - rop: its accounts and the operator.
// - fee: the L1, the L2, the Portal owner, the ClaimFPC that it funds, the fee asset, the converter and the pool terms
//   other than the minimum.
// - rly: the L1 and the L2.
// Two units can stay:
// - ftb: the current table stays while it has this night's owner, L2 and beneficiary row, this build's initcode gives
//   its address, and the night only appends to it (appendsTo). Otherwise its digest covers the name owner, the L2, the
//   beneficiary row, its initcode, the rows, and the table that it replaces.
// - dep: the current deployment stays while its accounts stay and it only gains bridges and features (planEntry).
//   Otherwise its digest covers its accounts, bridges and features, and the deployment that it replaces.
// A replacement's digest covers the ID it replaces, so a later night never returns to an earlier ID.
export function planNightlyIds(
  config: NightlyConfig,
  inputs: NightlyInputs,
  current: CurrentDeployment | null,
): NightlyPlan {
  const { oxide, chain, code } = inputs;
  const { rollupVersion } = oxide;
  const rows: Record<string, PlannedRow> = {};
  for (const key of sweepFeeRows(inputs.sweepFees)) {
    const bridge = oxide.bridges[key];
    requireValue(bridge, `${oxide.deploymentId} lists no bridge ${key}, a row of the name-core seed`);
    rows[key] = {
      bridge: bridge.id,
      token: bridge.token.toLowerCase(),
      portal: bridge.portal.toLowerCase(),
      fees: rowTypeFees(inputs.sweepFees, key),
    };
  }
  const bridgeIds = Object.fromEntries(Object.entries(rows).map(([key, row]) => [key, row.bridge]));

  const featureIds: Record<string, string> = {};
  for (const key of config.features) {
    const feature = inputs.features[key];
    requireValue(feature, `the nightly deployment has no feature seed fea-${key}`);
    const bridges = Object.fromEntries(
      Object.entries(feature.bridges).map(([role, row]) => {
        requireValue(rows[row], `feature seed fea-${key} binds row ${row}, which the name-core seed lacks`);
        return [role, rows[row].bridge];
      }),
    );
    featureIds[key] = hashedId(`fea-${key}`, { chain, rollupVersion, project: feature.project, bridges });
  }

  const owner = inputs.nameOwner.toLowerCase();
  const accountsId = hashedId('acc', {
    chain,
    owner,
    domainOwner: inputs.domainOwner.toLowerCase(),
    seed: inputs.accountsSeedSha256,
  });
  const nameCoreId = hashedId('nc', { accounts: accountsId, owner });
  const { minFundableBalance: _minimum, ...terms } = inputs.fees.pool;

  const table = { owner, rollupVersion, beneficiaryRow: inputs.beneficiaryRow };
  const live = current?.forwardingTable;
  const keepsTable =
    current !== null &&
    live !== undefined &&
    live.codeMatches &&
    live.owner.toLowerCase() === owner &&
    live.rollupVersion === rollupVersion &&
    live.beneficiaryRow === inputs.beneficiaryRow &&
    appendsTo(current.tableRows, rows, current.nameCore === nameCoreId);

  const keepsDeployment =
    current !== null &&
    current.accounts === accountsId &&
    Object.entries(current.bridges).every(([key, id]) => bridgeIds[key] === id) &&
    current.features.every(id => Object.values(featureIds).includes(id));

  const [firstKey] = Object.keys(oxide.bridges).sort();
  return {
    bridgeIds,
    channelId: hashedId('chn', {
      chain,
      rollupVersion,
      operationExecutor: code.operationExecutor,
      broadcasterClassId: code.broadcasterClassId,
    }),
    accountsId,
    nameCoreId,
    operatorId: hashedId('rop', { accounts: accountsId, operator: inputs.operator.toLowerCase() }),
    feesId: hashedId('fee', {
      chain,
      rollupVersion,
      owner: oxide.portalOwner.toLowerCase(),
      claimFpc: inputs.fees.claimFpc,
      feeAsset: inputs.fees.feeAsset,
      converter: inputs.fees.converter,
      terms,
    }),
    featureIds,
    forwardingTableId: keepsTable
      ? live!.id
      : hashedId('ftb', { ...table, code: code.forwardingTable, rows, replaces: live?.id ?? null }),
    deploymentId: keepsDeployment
      ? current.id
      : hashedId('dep', {
          accounts: accountsId,
          bridges: bridgeIds,
          features: featureIds,
          replaces: current?.id ?? null,
        }),
    relayerId: hashedId('rly', { chain, rollupVersion }),
    portal: oxide.bridges[firstKey!]!.portal.toLowerCase(),
  };
}

function initcode(file: string, args: unknown[] = []): Hex {
  const artifact = readArtifact(file);
  return encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode, args } as never);
}

const executorArtifact = 'OperationExecutor.sol/OperationExecutor.json';
const tableArtifact = 'ForwardingTable.sol/ForwardingTable.json';

// The address of a forwarding table under its ID, from this build's initcode: the label of the module's salt is
// forwarding-table, and Etherplan deploys through its CREATE2 factory.
function tableAddress(environment: string, id: string, owner: string, rollupVersion: string, beneficiary: string) {
  const salt = keccak256(stringToHex(`${etherplanMixer(environment, 'forwardingTable', id)}:forwarding-table`));
  const code = initcode(tableArtifact, [{ owner, rollupVersion: BigInt(rollupVersion), beneficiary, rows: [] }]);
  return getContractAddress({ opcode: 'CREATE2', from: create2Factory, salt, bytecode: code }).toLowerCase();
}

// The class ID of the Broadcaster that @obsidion/contracts pins.
async function broadcasterClassId(): Promise<string> {
  const [{ loadContractArtifact }, { getContractClassFromArtifact }] = await Promise.all([
    import('@aztec-labs/aztec.js/abi'),
    import('@aztec-labs/stdlib/contract'),
  ]);
  const artifact = loadContractArtifact(parseJson(readFileSync(broadcasterArtifact), broadcasterArtifact) as never);
  return (await getContractClassFromArtifact(artifact)).id.toString();
}

// Oxide's current deployment: the one that its bridges/current.json names, read from its bridges file.
function readOxideSide(site: string): OxideSide {
  const currentUrl = new URL('bridges/current.json', site).href;
  const named = record(
    parseJson(run('curl', ['-fsSL', '--max-time', '60', currentUrl]).stdout, currentUrl),
    currentUrl,
  );
  const deploymentId = parseUnitId('entry', named.deploymentId, `${currentUrl} deploymentId`);
  const deployment = oxideDeployment(readBridgesFile(bridgesFileUrl(site)), deploymentId);
  return {
    deploymentId,
    rollupVersion: deployment.rollupVersion,
    portalOwner: deployment.portalOwner,
    bridges: Object.fromEntries(
      Object.entries(deployment.bridges).map(([key, bridge]) => [
        key,
        { id: bridge.bridgeId, token: bridge.underlying.toLowerCase(), portal: bridge.portal.toLowerCase() },
      ]),
    ),
  };
}

// The app deployment that the app manifest's apps/current.json in `bucket` names, or null when it has none.
function readCurrentDeployment(store: Store, bucket: string, majorVersion: string): CurrentDeployment | null {
  const site = deployEnvironment();
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'zkmoney-nightly-'));
  let named: unknown;
  try {
    const key = `${publicReleasePrefix(majorVersion, site.name, 'oxide-app')}/current.json`;
    named = readPublic(bucket, key, site.region, path.join(temporary, 'current.json'))?.value;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  if (named === undefined) return null;
  const id = parseUnitId('entry', record(named, 'apps/current.json').deploymentId, 'current deployment ID');
  const entry = readCurrent(store, entryUnit, id);
  requireValue(entry, `the current deployment ${id} has no record`);
  const { requires } = entry.record;
  const roles = (prefix: string) => Object.keys(requires).filter(role => role.startsWith(prefix));
  const nameCore = readNameCore(store, requires.nameCore!.ref);
  const table = readForwardingTable(store, requires.forwardingTable!.ref);
  return {
    id,
    accounts: requires.accounts!.id,
    bridges: Object.fromEntries(roles('bridge:').map(role => [role.slice('bridge:'.length), requires[role]!.id])),
    features: roles('feature:').map(role => requires[role]!.id),
    nameCore: nameCore.id,
    forwardingTable: {
      id: table.id,
      owner: table.owner,
      rollupVersion: table.rollupVersion,
      beneficiaryRow: table.beneficiaryRow,
      codeMatches:
        tableAddress(site.name, table.id, table.owner, table.rollupVersion, table.initialBeneficiary) === table.table,
    },
    tableRows: nameCore.tableRows
      ? Object.fromEntries(
          Object.values(nameCore.tableRows).map(row => [
            row.token,
            {
              portal: row.portal,
              fees: Object.fromEntries(
                Object.values(row.factories).map(({ sipaType, sweepTip, beneficiaryFee }) => [
                  sipaType,
                  { sweepTip, beneficiaryFee },
                ]),
              ),
            },
          ]),
        )
      : null,
  };
}

function pairs(values: Record<string, string>): string {
  return Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join(',');
}

// plan_nightly_ids OUTPUT_FILE: chooses the unit IDs of the target's nightly deployment (planNightlyIds) and writes
// them, with the inputs of deploy-oxide-periphery.yml, the relayer and the Portal that the relayer and the wallet pin,
// to OUTPUT_FILE and to GITHUB_OUTPUT when it is set. It reads TARGET_ENVIRONMENT, RELEASE_BUCKET (the unit records),
// MANIFEST_BUCKET (the app manifest) and MAJOR_VERSION, the environment's AWS settings, Oxide's bridges files and the
// build's contract artifacts.
export async function planNightlyIdsCommand(args: string[]): Promise<void> {
  const [outputFile, ...extra] = args;
  requireValue(outputFile && extra.length === 0, 'usage: plan_nightly_ids OUTPUT_FILE');
  const site = deployEnvironment();
  const environment = site.name;
  const majorVersion = stringField(process.env.MAJOR_VERSION, 'MAJOR_VERSION', /^[1-9][0-9]*$/);
  const store = s3Store(stringField(process.env.RELEASE_BUCKET, 'RELEASE_BUCKET'), environment);
  const manifestBucket = stringField(process.env.MANIFEST_BUCKET, 'MANIFEST_BUCKET');
  const config = parseNightlyConfig(
    record(targetDocument(environment)?.oxidePeriphery, `${environment} oxidePeriphery`).nightly,
    `${environment} nightly`,
  );
  // With sharedSeeds, any label reads the seed of its seed name.
  const seed = (name: string) => `${name}-plan`;
  const oxide = readOxideSide(site.oxide.site);
  const inputs: NightlyInputs = {
    chain: { chainId: site.chain.chainId, genesisHash: site.chain.genesisHash.toLowerCase() },
    oxide,
    nameOwner: nameOwner(environment),
    domainOwner: domainOwner(environment),
    operator: resolverOperator(environment),
    accountsSeedSha256: readAccountsSeed(environment, seed('acc'))?.sha256 ?? null,
    features: Object.fromEntries(
      config.features.map(key => [key, readFeatureSeedFile(environment, seed(`fea-${key}`))]),
    ),
    beneficiaryRow: readForwardingTableSeed(environment, seed('ftb')).seed.beneficiaryRow,
    sweepFees: readNameCoreSeed(environment, seed('nc')).seed.sweepFees,
    fees: readFeesSeed(environment, seed('fee')).seed,
    code: {
      operationExecutor: keccak256(initcode(executorArtifact)),
      forwardingTable: keccak256(readArtifact(tableArtifact).bytecode),
      broadcasterClassId: await broadcasterClassId(),
    },
  };
  const current = readCurrentDeployment(store, manifestBucket, majorVersion);
  const plan = planNightlyIds(config, inputs, current);
  const outputs = {
    unit_tag: 'nightly',
    oxide_deployment: oxide.deploymentId,
    bridge_ids: pairs(plan.bridgeIds),
    forwarding_table_id: plan.forwardingTableId,
    deployment_id: plan.deploymentId,
    channel_id: plan.channelId,
    accounts_id: plan.accountsId,
    name_core_id: plan.nameCoreId,
    operator_id: plan.operatorId,
    fees_id: plan.feesId,
    features: pairs(plan.featureIds),
    relayer_id: plan.relayerId,
    portal: plan.portal,
    manifest_url: `https://${site.domain}/manifest/v${majorVersion}/${environment}/releases.json`,
  };
  writeFileSync(outputFile, `${JSON.stringify({ previous: current?.id ?? null, oxide, plan, outputs }, null, 2)}\n`);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(outputs)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(''),
    );
  console.log(JSON.stringify({ previous: current?.id ?? null, ...outputs }, null, 2));
}
