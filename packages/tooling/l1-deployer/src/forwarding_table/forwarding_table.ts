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

export type ForwardingTableSeed = { beneficiaryRow: string };

export function parseForwardingTableSeedDocument(value: unknown): ForwardingTableSeed {
  const document = record(value, 'forwarding-table seed');
  requireValue(
    Object.keys(document).length === 1 && 'beneficiaryRow' in document,
    'forwarding-table seed must contain only beneficiaryRow; name-core holds the rows and their fees',
  );
  return { beneficiaryRow: stringField(document.beneficiaryRow, 'forwarding-table beneficiaryRow', rowKeyPattern) };
}

export function forwardingTableBeneficiary(bridge: { id: string; fpcFunder?: string | null }): string {
  requireValue(
    bridge.fpcFunder,
    `the beneficiary row's bridge ${bridge.id} has no FPC funder, so it cannot be a new table's first beneficiary`,
  );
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
  table: string;
  initialBeneficiary: string;
  beneficiary: string;
  beneficiaryRow: string;
  calls: Json;
};

export type ForwardingTableReceipt = UnitRecord<ForwardingTableBody>;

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

export function forwardingTableInputs(
  environment: string,
  id: string,
  owner: string,
  rollupVersion: string,
  bridges: Record<string, Awaited<ReturnType<typeof bridgeInputs>>>,
  store: Store,
  jar: string,
) {
  parseUnitId('forwardingTable', id);
  const { seed, sha256: seedSha256 } = readForwardingTableSeed(environment, id);
  const bridge = bridges[seed.beneficiaryRow];
  requireValue(bridge, `forwarding-table beneficiary row ${seed.beneficiaryRow} has no selected bridge`);
  const current = readCurrent(store, forwardingTableUnit, id);
  const initialBeneficiary = current?.record.initialBeneficiary ?? forwardingTableBeneficiary(bridge);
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
    variables: {
      mixer: etherplanMixer(environment, 'forwardingTable', id),
      owner,
      initialBeneficiary,
      previousBeneficiary: current?.record.calls.setBeneficiary ?? initialBeneficiary,
    },
    evidence: {
      id,
      seed,
      seedSha256,
      previous: current?.ref ?? null,
      initialBeneficiary,
      beneficiary: jar,
    },
  };
}

export async function publishForwardingTable(input: {
  bucket: string;
  environment: string;
  sourceCommit: string;
  evidence: Json;
  owner: string;
  bridges: Record<string, CatalogRef>;
  fees: CatalogRef;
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
  const fees = readFees(store, input.fees);
  const beneficiary = fees.jar;
  requireValue(
    beneficiary === String(evidence.beneficiary).toLowerCase(),
    `the table pays ${beneficiary}, not the prepared beneficiary ${String(evidence.beneficiary)}`,
  );
  const receipt = {
    stage: 'deployed',
    requires: { ...resolved.requires, fees: dependency('identity', input.fees, fees) },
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
