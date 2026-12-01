import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { keccak256, stringToHex } from 'viem';

import { type BridgeReceipt, readBridge } from '../bridge/bridge_receipt.js';
import type { bridgeInputs } from '../bridge/prepare_bridge_inputs.js';
import {
  address,
  bytes32,
  environmentsDirectory,
  parseJson,
  record,
  requireValue,
  run,
  stringField,
} from '../lib/commands.js';
import { environmentName, rollupVersionPattern } from '../lib/environment.js';
import { l1Rpc } from '../lib/l2.js';
import { type CatalogRef, sha256 } from '../lib/s3_catalog_store.js';
import { seedName } from '../lib/seed_name.js';
import { etherplanMixer, parseUnitId } from '../lib/unit_id.js';
import {
  type Requires,
  type Store,
  type UnitRecord,
  type UnitSpec,
  parseRevisionRef,
  publishRevision,
  readCurrent,
  readRecord,
  requireAnchor,
  requireDependency,
  s3Store,
  sameIdentity,
  sameRef,
  unchangedRevision,
} from '../lib/unit_record.js';
import { type UnitResult, unitResource } from '../lib/unit_result.js';
import { liveCall, zeroAddress } from '../names/common.js';
import { bridgeRole, resolveRowBridges, rowKeyPattern } from '../names/row_bridges.js';

export { bridgeRole, rowKeyPattern };

type Json = Record<string, unknown>;

// The fee converter that the unit deploys with the table: the Uniswap TJAR factory, the Chainlink ETH/USD feed that
// its setter reads, and the value of one release, in USD with 18 decimals. Its jar pays the FeePool of the run's
// fee-pool feature.
type FeeConverterSeed = {
  factoryAddress: string;
  factoryCodeHash: string;
  ethUsdFeedAddress: string;
  ethUsdFeedCodeHash: string;
  targetUsd: string;
};

// `beneficiaryRow` names the row whose bridge's FPC funder is the table beneficiary. The FPC funder converts only its
// bridge's token, so only that row can charge a beneficiary fee. Name-core writes the rows and their fees. A table
// deployed with a fee converter pays the converter's jar instead.
export type ForwardingTableSeed = { beneficiaryRow: string; feeConverter?: FeeConverterSeed };

export function parseForwardingTableSeedDocument(value: unknown): ForwardingTableSeed {
  const document = record(value, 'forwarding-table seed');
  requireValue(
    'beneficiaryRow' in document &&
      Object.keys(document).every(key => ['beneficiaryRow', 'feeConverter'].includes(key)),
    'forwarding-table seed must contain only beneficiaryRow and feeConverter; name-core holds the rows and their fees',
  );
  const beneficiaryRow = stringField(document.beneficiaryRow, 'forwarding-table beneficiaryRow', rowKeyPattern);
  return document.feeConverter === undefined
    ? { beneficiaryRow }
    : { beneficiaryRow, feeConverter: parseFeeConverterSeed(document.feeConverter) };
}

function parseFeeConverterSeed(value: unknown): FeeConverterSeed {
  const converter = record(value, 'fee converter');
  const fields = ['factoryAddress', 'factoryCodeHash', 'ethUsdFeedAddress', 'ethUsdFeedCodeHash', 'targetUsd'];
  requireValue(
    Object.keys(converter).sort().join() === [...fields].sort().join(),
    `fee converter must contain exactly ${fields.join(', ')}`,
  );
  const targetUsd = stringField(converter.targetUsd, 'fee converter targetUsd', /^[1-9][0-9]*$/);
  requireValue(BigInt(targetUsd) < 2n ** 256n, 'fee converter targetUsd must fit a uint256');
  return {
    factoryAddress: stringField(converter.factoryAddress, 'fee converter factoryAddress', address).toLowerCase(),
    factoryCodeHash: stringField(converter.factoryCodeHash, 'fee converter factoryCodeHash', bytes32),
    ethUsdFeedAddress: stringField(
      converter.ethUsdFeedAddress,
      'fee converter ethUsdFeedAddress',
      address,
    ).toLowerCase(),
    ethUsdFeedCodeHash: stringField(converter.ethUsdFeedCodeHash, 'fee converter ethUsdFeedCodeHash', bytes32),
    targetUsd,
  };
}

// The table beneficiary: the FPC funder of the beneficiary row's bridge. A bridge revision can deploy a new funder, so
// the beneficiary follows it. Lowercase, as the record gives it: Etherplan hashes the text of an input.
export function forwardingTableBeneficiary(bridge: Pick<BridgeReceipt, 'fpcFunder'>): string {
  return bridge.fpcFunder.toLowerCase();
}

export function forwardingTableSeedFile(environment: string, id: string): string {
  stringField(environment, 'environment', environmentName);
  parseUnitId('forwardingTable', id);
  return path.join(
    environmentsDirectory(),
    'deployments/seeds',
    environment,
    'forwarding-tables',
    `${seedName(environment, id)}.json`,
  );
}

export function readForwardingTableSeed(
  environment: string,
  id: string,
): { seed: ForwardingTableSeed; sha256: string } {
  const file = forwardingTableSeedFile(environment, id);
  requireValue(existsSync(file), `missing checked-in forwarding-table seed: ${file}`);
  const bytes = readFileSync(file);
  return { seed: parseForwardingTableSeedDocument(parseJson(bytes, 'forwarding-table seed')), sha256: sha256(bytes) };
}

export type ForwardingTableBody = Json & {
  owner: string;
  rollupVersion: string;
  // The table address. Each SIPA factory pins it, so it is fixed for the ID.
  table: string;
  // The constructor's beneficiary, so it is fixed for the ID; `beneficiary` is the current one.
  initialBeneficiary: string;
  beneficiary: string;
  // The only row that can charge a beneficiary fee. Name-core writes the fees of the rows for life, so it is fixed
  // for the ID.
  beneficiaryRow: string;
  // The fee converter deployed with the table, whose jar is `beneficiary`. A record without one omits it.
  feeConverter?: FeeConverterRecord;
  calls: Json;
};

type FeeConverterRecord = {
  feePoolFeature: string;
  feePool: string;
  thresholdSetter: string;
  jar: string;
  releaser: string;
};

function parseFeeConverterRecord(value: unknown): FeeConverterRecord {
  const converter = record(value, 'fee converter');
  return {
    feePoolFeature: parseUnitId('feature', converter.feePoolFeature),
    feePool: stringField(converter.feePool, 'fee converter FeePool', address).toLowerCase(),
    thresholdSetter: stringField(converter.thresholdSetter, 'fee converter setter', address).toLowerCase(),
    jar: stringField(converter.jar, 'fee converter jar', address).toLowerCase(),
    releaser: stringField(converter.releaser, 'fee converter releaser', address).toLowerCase(),
  };
}

export type ForwardingTableReceipt = UnitRecord<ForwardingTableBody>;

// The table that routes the sweeps of every SIPA of the factories that pin it, for one rollup version. The owner, the
// rollup version and the first beneficiary are constructor inputs, so they are fixed for the ID, and so is the table
// address. Each SIPA factory of name-core pins the table, and name-core writes a row for each token with the fees of
// its own factories. A revision can change only the beneficiary, which follows the FPC funder of the beneficiary row's
// bridge, or the jar of the fee converter. The table is append-only, so a new Portal for a listed token or a new fee
// for a listed factory needs a new table ID, and so new factories.
export const forwardingTableUnit: UnitSpec<ForwardingTableBody> = {
  kind: 'forwardingTable',
  stages: ['deployed'],
  anchoredBy: [],
  fixed: body => ({
    owner: body.owner,
    rollupVersion: body.rollupVersion,
    initialBeneficiary: body.initialBeneficiary,
    table: body.table,
    beneficiaryRow: body.beneficiaryRow,
  }),
  facts: ({ sourceCommit: _commit, plans: _plans, observed: _observed, ...facts }) => facts,
  parseBody: (r, { requires }) => {
    const beneficiaryRow = stringField(r.beneficiaryRow, 'forwarding-table beneficiary row', rowKeyPattern);
    requireDependency(requires, bridgeRole(beneficiaryRow), 'bridge', 'identity');
    requireValue(
      Object.keys(requires).every(role => role === bridgeRole(beneficiaryRow)),
      'a forwarding table requires only the bridge of its beneficiary row',
    );
    const beneficiary = stringField(r.beneficiary, 'forwarding-table beneficiary', address).toLowerCase();
    const feeConverter = r.feeConverter === undefined ? undefined : parseFeeConverterRecord(r.feeConverter);
    const calls = record(r.calls, 'recorded calls');
    requireValue(
      !feeConverter || (beneficiary === feeConverter.jar && calls.setBeneficiary === feeConverter.jar),
      'a forwarding table deployed with a fee converter pays its jar',
    );
    return {
      ...r,
      owner: stringField(r.owner, 'forwarding-table owner', address),
      rollupVersion: stringField(r.rollupVersion, 'forwarding-table rollup version', rollupVersionPattern),
      table: stringField(r.table, 'forwarding table', address).toLowerCase(),
      initialBeneficiary: stringField(r.initialBeneficiary, 'initial beneficiary', address).toLowerCase(),
      beneficiary,
      beneficiaryRow,
      ...(feeConverter ? { feeConverter } : {}),
      calls,
    };
  },
};

export function readForwardingTable(store: Store, ref: unknown): ForwardingTableReceipt {
  return readRecord(store, forwardingTableUnit, ref);
}

// The bridge of the table's beneficiary row, which must still have the identity the table recorded.
export function forwardingTableBridge(store: Store, table: ForwardingTableReceipt): BridgeReceipt {
  const upstream = table.requires[bridgeRole(table.beneficiaryRow)]!;
  const bridge = readBridge(store, upstream.ref);
  requireValue(
    sameIdentity(bridge, upstream),
    `requires.${bridgeRole(table.beneficiaryRow)} recorded another identity than ${bridge.id} has`,
  );
  return bridge;
}

type Resolved = { bridge: BridgeReceipt; rollupVersion: string; requires: Requires };

// The bridge of the beneficiary row, from the bridges of a run. The table needs no other bridge: name-core binds the
// bridge of each row and writes the rows.
export function resolveForwardingTable(
  store: Store,
  seed: ForwardingTableSeed,
  bridgeRefs: Record<string, CatalogRef>,
): Resolved {
  const ref = bridgeRefs[seed.beneficiaryRow];
  requireValue(ref, `the bridges of the run have no beneficiary row ${seed.beneficiaryRow}`);
  const resolved = resolveRowBridges(store, { [seed.beneficiaryRow]: ref });
  return {
    bridge: resolved.bridges[seed.beneficiaryRow]!.bridge,
    rollupVersion: resolved.rollupVersion,
    requires: resolved.requires,
  };
}

export function requireLive(actual: unknown, expected: unknown, name: string): void {
  requireValue(String(actual).toLowerCase() === String(expected).toLowerCase(), `${name} differs: ${String(actual)}`);
}

// What a fee converter takes from its run: the rollup, the run's fee-pool feature and its fee asset, and the addresses
// of the setter and the FeePool once the deployer has measured them.
type FeeConverterRun = {
  rollup: string;
  feePool: { key: string; id: string; feeAsset: string } | null;
  measured: { thresholdSetter: string; feePool: string } | null;
};

// A table uses the selected bridge of its beneficiary row directly. Its Portal is verified by the bridge module.
export function forwardingTableInputs(
  environment: string,
  id: string,
  owner: string,
  rollupVersion: string,
  bridges: Record<string, Awaited<ReturnType<typeof bridgeInputs>>>,
  store: Store,
  converterRun: FeeConverterRun | null,
) {
  parseUnitId('forwardingTable', id);
  const { seed, sha256: seedSha256 } = readForwardingTableSeed(environment, id);
  const bridge = bridges[seed.beneficiaryRow];
  requireValue(bridge, `forwarding-table beneficiary row ${seed.beneficiaryRow} has no selected bridge`);
  requireValue(bridge.document.deployment.rollupVersion === rollupVersion, 'the beneficiary row serves another L2');
  const current = readCurrent(store, forwardingTableUnit, id);
  const beneficiary = forwardingTableBeneficiary(bridge);
  const initialBeneficiary = current?.record.initialBeneficiary ?? beneficiary;
  requireAnchor(
    forwardingTableUnit,
    current,
    {
      owner,
      rollupVersion,
      initialBeneficiary,
      table: current?.record.table ?? zeroAddress,
      beneficiaryRow: seed.beneficiaryRow,
    } as ForwardingTableBody,
    {},
  );
  const mixer = etherplanMixer(environment, 'forwardingTable', id);
  const converter = seed.feeConverter ? feeConverterInputs(seed.feeConverter, mixer, owner, converterRun) : null;
  return {
    id,
    seed,
    variables: {
      mixer,
      owner,
      initialBeneficiary,
      previousBeneficiary: current?.record.calls.setBeneficiary ?? zeroAddress,
      beneficiaryBridge: seed.beneficiaryRow,
      feeConverter: converter?.variables ?? null,
    },
    evidence: {
      id,
      seed,
      seedSha256,
      previous: current?.ref ?? null,
      initialBeneficiary,
      beneficiary: converter?.evidence.jar ?? beneficiary,
      feeConverter: converter?.evidence ?? null,
    },
  };
}

// The owner of the fee jar and its releaser, so that only the setter changes the release terms.
const deadOwner = '0x000000000000000000000000000000000000dEaD';
// The threshold of a new jar: no one can pay it, so the jar stays closed until the setter writes a quote.
const closedThreshold = (2n ** 256n - 1n).toString();

// The factory scopes the salt to its caller, the name owner. The salt names the fee-pool feature and the setter's seed
// inputs, so a new FeePool or a new setter gets a new jar.
function feeConverterInputs(
  seed: FeeConverterSeed,
  mixer: string,
  owner: string,
  converterRun: FeeConverterRun | null,
) {
  const feePool = converterRun?.feePool;
  requireValue(converterRun && feePool, 'a fee converter needs a fee-pool feature in its run');
  const salt = keccak256(stringToHex(`${mixer}:${feePool.id}:${seed.ethUsdFeedAddress}:${seed.targetUsd}`));
  const predicted = run('cast', [
    'call',
    seed.factoryAddress,
    'predictJar(address,bytes32)(address)',
    owner,
    salt,
    '--rpc-url',
    l1Rpc(),
  ]).stdout.trim();
  const jar = stringField(predicted, 'predicted fee jar', address).toLowerCase();
  const { measured } = converterRun;
  const releaser = measured && feeJarReleaser(seed, owner, salt, jar, feePool.feeAsset, measured);
  return {
    variables: {
      ...seed,
      rollup: converterRun.rollup,
      feePoolKey: feePool.key,
      jarOwner: deadOwner,
      closedThreshold,
      salt,
      jar,
      releaser,
    },
    evidence: { feePoolKey: feePool.key, feePoolFeature: feePool.id, jar, releaser, measured },
  };
}

// The jar's releaser. Before the jar exists, the factory call simulated from the name owner gives it.
function feeJarReleaser(
  seed: FeeConverterSeed,
  owner: string,
  salt: string,
  jar: string,
  feeAsset: string,
  measured: NonNullable<FeeConverterRun['measured']>,
): string {
  const rpc = l1Rpc();
  const cast = (args: string[]) => run('cast', [...args, '--rpc-url', rpc]).stdout.trim();
  if (cast(['code', jar]) === '0x') {
    const simulated = cast([
      'call',
      seed.factoryAddress,
      'deploy(address,address,uint256,address,address,bytes32)(address,address)',
      feeAsset,
      measured.feePool,
      closedThreshold,
      deadOwner,
      measured.thresholdSetter,
      salt,
      '--from',
      owner,
    ]).split('\n')[1];
    return stringField(simulated, 'fee jar releaser', address).toLowerCase();
  }
  const releaser = stringField(cast(['call', jar, 'releaser()(address)']), 'fee jar releaser', address).toLowerCase();
  // A change to the setter's code also moves the setter, and the jar keeps the setter it was deployed with.
  requireLive(cast(['call', releaser, 'configSetter()(address)']), measured.thresholdSetter, `fee jar ${jar} setter`);
  return releaser;
}

// The converter that the run deployed: the setter of the forwarding-table module, and the FeePool of the fee-pool feature's.
function deployedFeeConverter(evidence: Json, unit: UnitResult, feePool: UnitResult | undefined): FeeConverterRecord {
  requireValue(feePool, 'the fee converter needs the result of its fee-pool feature');
  return parseFeeConverterRecord({
    feePoolFeature: evidence.feePoolFeature,
    feePool: unitResource(feePool, 'contract', 'feePool').address,
    thresholdSetter: unitResource(unit, 'contract', 'feeJarThresholdSetter').address,
    jar: evidence.jar,
    releaser: evidence.releaser,
  });
}

// Publishes one forwarding table of the completed root. `evidence` is the table's evidence of prepare_root_inputs,
// `bridges` has the bridge revisions that this run published, by row key, `unit` is the result of the table's module,
// and `feePool` the result of the fee-pool feature that its fee converter pays.
export async function publishForwardingTable(input: {
  bucket: string;
  environment: string;
  sourceCommit: string;
  evidence: Json;
  owner: string;
  bridges: Record<string, CatalogRef>;
  unit: UnitResult;
  feePool: UnitResult | undefined;
}): Promise<CatalogRef> {
  const { bucket, environment, evidence } = input;
  const id = parseUnitId('forwardingTable', evidence.id);
  const store = s3Store(bucket, environment);
  const { seed, sha256: seedSha256 } = readForwardingTableSeed(environment, id);
  requireValue(seedSha256 === evidence.seedSha256, 'forwarding-table seed changed since preparation');
  const resolved = resolveForwardingTable(store, seed, input.bridges);
  const current = readCurrent(store, forwardingTableUnit, id);
  const expected =
    evidence.previous === null ? null : parseRevisionRef(evidence.previous, environment, 'forwardingTable').ref;
  requireValue(sameRef(current?.ref, expected), 'forwarding-table current receipt changed since preparation');
  const rpc = stringField(process.env.ETH_RPC_URL, 'ETH_RPC_URL');
  const table = unitResource(input.unit, 'contract', 'forwardingTable').address.toLowerCase();
  requireValue(
    !current || current.record.table === table,
    `the forwarding table moved from ${current?.record.table} to ${table}; it is fixed for ${id}`,
  );
  const owner = stringField(input.owner, 'owner', address);
  const feeConverter =
    evidence.feeConverter == null
      ? null
      : deployedFeeConverter(record(evidence.feeConverter, 'fee converter evidence'), input.unit, input.feePool);
  const beneficiary = feeConverter?.jar ?? forwardingTableBeneficiary(resolved.bridge);
  const receipt = {
    stage: 'deployed',
    requires: resolved.requires,
    sourceCommit: input.sourceCommit,
    owner,
    rollupVersion: resolved.rollupVersion,
    table,
    initialBeneficiary: stringField(evidence.initialBeneficiary, 'initial beneficiary', address).toLowerCase(),
    beneficiary,
    beneficiaryRow: seed.beneficiaryRow,
    // Absent without a converter, so such a table keeps its current revision.
    ...(feeConverter ? { feeConverter } : {}),
    seed,
    seedSha256,
    calls: { setBeneficiary: beneficiary },
  };
  // A table that would publish nothing keeps its current revision. The table of a new revision is read on the chain
  // first, and the record names the block of that read.
  const unchanged = unchangedRevision(store, forwardingTableUnit, id, receipt, { expected });
  if (unchanged) return unchanged;
  requireLive(liveCall(rpc, table, 'owner()(address)'), owner, 'forwarding-table owner');
  requireLive(
    liveCall(rpc, table, 'ROLLUP_VERSION()(uint256)').split(' ')[0],
    resolved.rollupVersion,
    'table rollup version',
  );
  requireLive(liveCall(rpc, table, '$beneficiary()(address)'), beneficiary, 'table beneficiary');
  if (feeConverter) {
    requireLive(liveCall(rpc, feeConverter.jar, 'owner()(address)'), deadOwner, 'fee jar owner');
    requireLive(liveCall(rpc, feeConverter.jar, 'releaser()(address)'), feeConverter.releaser, 'fee jar releaser');
    requireLive(
      liveCall(rpc, feeConverter.releaser, 'configSetter()(address)'),
      feeConverter.thresholdSetter,
      'fee jar setter',
    );
    requireLive(
      liveCall(rpc, feeConverter.thresholdSetter, 'RECIPIENT()(address)'),
      feeConverter.feePool,
      'fee converter recipient',
    );
  }
  const observed = { block: run('cast', ['block-number', '--rpc-url', rpc]).stdout.trim() };
  return publishRevision(store, forwardingTableUnit, id, { ...receipt, observed }, { expected }).ref;
}
