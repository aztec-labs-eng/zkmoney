import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { type BridgeReceipt, readBridge } from '../bridge/bridge_receipt.js';
import type { bridgeInputs } from '../bridge/prepare_bridge_inputs.js';
import { readFees } from '../fees/fees.js';
import { address, environmentsDirectory, parseJson, record, requireValue, run, stringField } from '../lib/commands.js';
import { environmentName, rollupVersionPattern } from '../lib/environment.js';
import { type CatalogRef, sha256 } from '../lib/s3_catalog_store.js';
import { seedName } from '../lib/seed_name.js';
import { etherplanMixer, parseUnitId } from '../lib/unit_id.js';
import {
  type Requires,
  type Store,
  type UnitRecord,
  type UnitSpec,
  dependency,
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

// `beneficiaryRow` names the row whose bridge's FPC funder is the table beneficiary. The FPC funder converts only its
// bridge's token, so only that row can charge a beneficiary fee. Name-core writes the rows and their fees. A table of a
// deployment with fees pays their jar instead.
export type ForwardingTableSeed = { beneficiaryRow: string };

export function parseForwardingTableSeedDocument(value: unknown): ForwardingTableSeed {
  const document = record(value, 'forwarding-table seed');
  requireValue(
    Object.keys(document).length === 1 && 'beneficiaryRow' in document,
    'forwarding-table seed must contain only beneficiaryRow; name-core holds the rows and their fees',
  );
  return { beneficiaryRow: stringField(document.beneficiaryRow, 'forwarding-table beneficiaryRow', rowKeyPattern) };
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
  calls: Json;
};

export type ForwardingTableReceipt = UnitRecord<ForwardingTableBody>;

// The table that routes the sweeps of every SIPA of the factories that pin it, for one rollup version. The owner, the
// rollup version and the first beneficiary are constructor inputs, so they are fixed for the ID, and so is the table
// address. Each SIPA factory of name-core pins the table, and name-core writes a row for each token with the fees of
// its own factories. A revision can change only the beneficiary: the jar of the fees that the table requires, or else
// the FPC funder of the beneficiary row's bridge. The table is append-only, so a new Portal for a listed token or a new
// fee for a listed factory needs a new table ID, and so new factories.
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
    if (requires.fees) requireDependency(requires, 'fees', 'fees', 'identity');
    requireValue(
      Object.keys(requires).every(role => role === bridgeRole(beneficiaryRow) || role === 'fees'),
      'a forwarding table requires only the bridge of its beneficiary row and the fees whose jar it pays',
    );
    return {
      ...r,
      owner: stringField(r.owner, 'forwarding-table owner', address),
      rollupVersion: stringField(r.rollupVersion, 'forwarding-table rollup version', rollupVersionPattern),
      table: stringField(r.table, 'forwarding table', address).toLowerCase(),
      initialBeneficiary: stringField(r.initialBeneficiary, 'initial beneficiary', address).toLowerCase(),
      beneficiary: stringField(r.beneficiary, 'forwarding-table beneficiary', address).toLowerCase(),
      beneficiaryRow,
      calls: record(r.calls, 'recorded calls'),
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

// A table uses the selected bridge of its beneficiary row directly. Its Portal is verified by the bridge module.
// `fees` gives the key and the jar of the run's fees, which the table pays, or null for a run without fees.
export function forwardingTableInputs(
  environment: string,
  id: string,
  owner: string,
  rollupVersion: string,
  bridges: Record<string, Awaited<ReturnType<typeof bridgeInputs>>>,
  store: Store,
  fees: { key: string; jar: string } | null,
) {
  parseUnitId('forwardingTable', id);
  const { seed, sha256: seedSha256 } = readForwardingTableSeed(environment, id);
  const bridge = bridges[seed.beneficiaryRow];
  requireValue(bridge, `forwarding-table beneficiary row ${seed.beneficiaryRow} has no selected bridge`);
  requireValue(bridge.document.deployment.rollupVersion === rollupVersion, 'the beneficiary row serves another L2');
  const current = readCurrent(store, forwardingTableUnit, id);
  const funder = forwardingTableBeneficiary(bridge);
  const initialBeneficiary = current?.record.initialBeneficiary ?? funder;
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
  return {
    id,
    seed,
    variables: {
      mixer: etherplanMixer(environment, 'forwardingTable', id),
      owner,
      initialBeneficiary,
      previousBeneficiary: current?.record.calls.setBeneficiary ?? zeroAddress,
      beneficiaryBridge: seed.beneficiaryRow,
      fees: fees?.key ?? null,
    },
    evidence: {
      id,
      seed,
      seedSha256,
      previous: current?.ref ?? null,
      initialBeneficiary,
      beneficiary: fees?.jar ?? funder,
    },
  };
}

// Publishes one forwarding table of the completed root. `evidence` is the table's evidence of prepare_root_inputs,
// `bridges` has the bridge revisions that this run published, by row key, `fees` the fees revision that it published,
// whose jar the table pays, and `unit` is the result of the table's module.
export async function publishForwardingTable(input: {
  bucket: string;
  environment: string;
  sourceCommit: string;
  evidence: Json;
  owner: string;
  bridges: Record<string, CatalogRef>;
  fees: CatalogRef | undefined;
  unit: UnitResult;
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
  const fees = input.fees && readFees(store, input.fees);
  const beneficiary = fees ? fees.jar : forwardingTableBeneficiary(resolved.bridge);
  requireValue(
    beneficiary === String(evidence.beneficiary).toLowerCase(),
    `the table pays ${beneficiary}, not the prepared beneficiary ${String(evidence.beneficiary)}`,
  );
  const receipt = {
    stage: 'deployed',
    requires: fees ? { ...resolved.requires, fees: dependency('identity', input.fees!, fees) } : resolved.requires,
    sourceCommit: input.sourceCommit,
    owner,
    rollupVersion: resolved.rollupVersion,
    table,
    initialBeneficiary: stringField(evidence.initialBeneficiary, 'initial beneficiary', address).toLowerCase(),
    beneficiary,
    beneficiaryRow: seed.beneficiaryRow,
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
  const observed = { block: run('cast', ['block-number', '--rpc-url', rpc]).stdout.trim() };
  return publishRevision(store, forwardingTableUnit, id, { ...receipt, observed }, { expected }).ref;
}
