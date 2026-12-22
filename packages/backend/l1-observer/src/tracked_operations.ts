import { createLogger } from '@aztec-labs/foundation/log';

import { OxidePortalAbi } from '@oxide/l1-contracts/abis/OxidePortal.js';
import type { BroadcastL1Operation } from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { LegacyFrozenDepositRefundAbi, classifyL1Operation } from '@obsidion/l1-contracts/l1_operation_kind.js';

import {
  type Abi,
  type Address,
  BaseError,
  type ContractFunctionParameters,
  ExecutionRevertedError,
  type Hex,
  type PublicClient,
  decodeErrorResult,
  decodeFunctionData,
  getAddress,
} from 'viem';

import type { NodesByLabel } from './aztec_node.js';
import {
  type BroadcastTarget,
  type OperationExtractor,
  type ScannedOperation,
  broadcastTargets,
  extractBroadcastOperations,
  labelsOf,
  manifestBroadcasters,
  pruneProcessedTxs,
  scanBroadcasts,
} from './broadcast_scan.js';
import { type CheckResult, type Deadline, type LabelFailure, labelFailure } from './checks.js';
import type { Deployment, DeploymentManifest } from './deployment_manifest.js';
import { type ReadResult, multicallInChunks, resultOf } from './multicall.js';
import type { TrackedOperationRow, TrackedOperationState, TrackedOperationStore } from './tracked_operation_store.js';

const log = createLogger('oxide:l1-observer:tracked-operations');

export interface TrackedOperationCheckConfig {
  refundResimulateAfterSeconds: number;
  rowTtlSeconds: number;
  lookbackBlocks: number;
}

export interface TrackedOperationStats {
  refundPending: number;
  refundPendingOldestAgeSeconds: number;
}

export type TrackedOperationStatsByLabel = Map<string, TrackedOperationStats>;

interface RefundTarget {
  portal: Address;
  entry: Deployment | undefined;
}

interface SettleContext extends TrackedOperationCheckConfig {
  nowSeconds: number;
}

type RowRead = { status: 'failure'; error: Error } | { status: 'success'; spent: boolean; simulation?: string };

const MAX_ROWS_PER_LABEL = 100;

const RUNS = 'runs';

const SIMULATION_SENDER = '0x000000000000000000000000000000000000dEaD';

const REFUND_DONE_ERROR = 'OxidePortal__RefundNullifierAlreadySpent';

const PERMANENT_REFUND_ERRORS = [
  'OxidePortal__InvalidFrozenNotesRefundProof',
  'OxidePortal__InvalidFrozenDepositsRefundProof',
  'OxidePortal__InvalidUnprocessedDepositRefundProof',
  'ECDSAInvalidSignature',
  'ECDSAInvalidSignatureLength',
  'ECDSAInvalidSignatureS',
  ...(LegacyFrozenDepositRefundAbi as Abi).flatMap(item => (item.type === 'error' ? [item.name] : [])),
];

const STUCK_REFUND_ERRORS = ['OxidePortal__UnregisteredTEE', 'Caps__TxLimitSurpassed', 'Caps__GlobalLimitSurpassed'];

const REVERT_ABI = [...(OxidePortalAbi as Abi), ...(LegacyFrozenDepositRefundAbi as Abi)].filter(
  item => item.type === 'error',
);

const REFUND_FUNCTIONS = ['refundFrozenNotes', 'refundFrozenDeposits', 'refundUnprocessedDeposit'];

const REFUND_ABI = [
  ...(OxidePortalAbi as Abi).filter(item => item.type === 'function' && REFUND_FUNCTIONS.includes(item.name)),
  ...(LegacyFrozenDepositRefundAbi as Abi).filter(item => item.type === 'function'),
];

export async function updateTrackedOperations(args: {
  client: PublicClient;
  manifest: DeploymentManifest;
  nodes: NodesByLabel;
  store: TrackedOperationStore;
  config: TrackedOperationCheckConfig;
  nowSeconds: number;
  extractOperations?: OperationExtractor;
  deadline?: Deadline;
}): Promise<CheckResult<TrackedOperationStatsByLabel>> {
  const state = await args.store.load();
  const targets = broadcastTargets(args.manifest, args.nodes, deployment => deployment);
  const failures = await scanTargets(args, state, targets);
  pruneProcessedTxs(state, manifestBroadcasters(args.manifest));
  const manifestLabels = new Set(args.manifest.deployments.map(deployment => deployment.label));
  state.rows = state.rows.filter(row => manifestLabels.has(row.label));
  failures.push(...(await settleRows(args.client, state, { ...args.config, nowSeconds: args.nowSeconds })));
  capRows(state);
  if (args.deadline?.expired) {
    throw new Error('check deadline passed before save');
  }
  await args.store.save(state);
  const labels = [...new Set([...labelsOf(targets), ...state.rows.map(row => row.label)])];
  return { value: summarize(state, labels, args.nowSeconds), failures };
}

async function scanTargets(
  args: {
    manifest: DeploymentManifest;
    config: TrackedOperationCheckConfig;
    nowSeconds: number;
    extractOperations?: OperationExtractor;
    deadline?: Deadline;
  },
  state: TrackedOperationState,
  targets: BroadcastTarget<Deployment>[],
): Promise<LabelFailure[]> {
  const failures: LabelFailure[] = [];
  for (const target of targets) {
    try {
      const scan = { manifest: args.manifest, state, nowSeconds: args.nowSeconds };
      await scanBroadcasts(target, state, {
        extract: args.extractOperations ?? extractBroadcastOperations,
        visit: scanned => Promise.resolve(trackSafely(scan, scanned)),
        seedLookbackBlocks: args.config.lookbackBlocks,
        deadline: args.deadline,
      });
    } catch (error) {
      failures.push(...labelsOf([target]).map(label => labelFailure(label, error)));
    }
  }
  return failures;
}

interface Scan {
  manifest: DeploymentManifest;
  state: TrackedOperationState;
  nowSeconds: number;
}

function trackSafely(scan: Scan, scanned: ScannedOperation): void {
  try {
    track(scan, scanned);
  } catch (error) {
    log.error(`tracking an operation of broadcast tx ${scanned.l2TxHash} failed; the check skips it`, error, {
      event: 'tracked_operation_failed',
      l2TxHash: scanned.l2TxHash,
    });
  }
}

function track(scan: Scan, scanned: ScannedOperation): void {
  const { operation, l2TxHash } = scanned;
  const nullifiers = classifyL1Operation(operation) === 'refund' ? refundNullifiersOf(operation) : undefined;
  if (nullifiers === undefined) {
    return;
  }
  const { portal, entry } = refundTargetOf(scan.manifest, getAddress(operation.target.toString()));
  if (entry === undefined) {
    log.warn(`refund operation for ${portal} belongs to no manifest entry; the check ignores it`, {
      event: 'tracked_operation_foreign',
      portal,
      l2TxHash,
    });
    return;
  }
  addRow(scan.state, {
    label: entry.label,
    kind: 'refund',
    target: portal,
    calldata: calldataOf(operation),
    nullifiers,
    l2TxHash,
    broadcastAt: scanned.broadcastAt,
    firstSeen: scan.nowSeconds,
  });
}

/** The portal that a refund to `target` reaches: `target` itself, or the source portal of a migration subsidy. */
function refundTargetOf(manifest: DeploymentManifest, target: Address): RefundTarget {
  for (const entry of manifest.deployments) {
    const source = entry.migrationSources?.find(source => sameAddress(source.subsidy, target));
    if (source !== undefined) {
      return { portal: source.portal, entry };
    }
  }
  return { portal: target, entry: manifest.deployments.find(entry => sameAddress(entry.portal, target)) };
}

function refundNullifiersOf(operation: BroadcastL1Operation): Hex[] | undefined {
  try {
    const { args } = decodeFunctionData({ abi: REFUND_ABI, data: calldataOf(operation) });
    const call = args?.[0] as { nullifiers?: readonly Hex[]; siloedNullifier?: Hex } | undefined;
    const nullifiers = call?.nullifiers ?? (call?.siloedNullifier === undefined ? [] : [call.siloedNullifier]);
    return nullifiers.length === 0 ? undefined : [...nullifiers];
  } catch {
    return undefined;
  }
}

function calldataOf(operation: BroadcastL1Operation): Hex {
  return `0x${operation.calldata.toString('hex')}`;
}

function addRow(state: TrackedOperationState, row: TrackedOperationRow): void {
  const key = rowKey(row);
  if (!state.rows.some(existing => rowKey(existing) === key)) {
    state.rows.push(row);
  }
}

function rowKey(row: TrackedOperationRow): string {
  return row.calldata.toLowerCase();
}

function readsOf(row: TrackedOperationRow): ContractFunctionParameters[] {
  return row.nullifiers.map(nullifier => ({
    address: row.target,
    abi: OxidePortalAbi,
    functionName: '$isRefundNullifierSpent',
    args: [nullifier],
  }));
}

async function settleRows(
  client: PublicClient,
  state: TrackedOperationState,
  context: SettleContext,
): Promise<LabelFailure[]> {
  const reads = await readRows(client, state.rows, context);
  const failures: LabelFailure[] = [];
  state.rows = state.rows.filter((row, index) => {
    const read = reads[index];
    if (read.status === 'failure') {
      failures.push(labelFailure(row.label, read.error));
      row.failingSince ??= context.nowSeconds;
      return !expired(row, context.nowSeconds - row.failingSince, context.rowTtlSeconds);
    }
    delete row.failingSince;
    return keepRow(row, read, context);
  });
  return failures;
}

async function readRows(client: PublicClient, rows: TrackedOperationRow[], context: SettleContext): Promise<RowRead[]> {
  const reads = rows.map(readsOf);
  const results = await multicallInChunks<unknown>(client, reads.flat());
  let offset = 0;
  const values = reads.map(rowReads => valuesOf(results.slice(offset, (offset += rowReads.length))));
  return Promise.all(rows.map((row, index) => readRow(client, row, values[index], context)));
}

function valuesOf(results: ReadResult<unknown>[]): unknown[] | Error {
  try {
    return results.map(resultOf);
  } catch (error) {
    return error as Error;
  }
}

async function readRow(
  client: PublicClient,
  row: TrackedOperationRow,
  values: unknown[] | Error,
  context: SettleContext,
): Promise<RowRead> {
  if (!Array.isArray(values)) {
    return { status: 'failure', error: values };
  }
  const spent = values.some(Boolean);
  if (spent || !shouldSimulate(row, context)) {
    return { status: 'success', spent };
  }
  try {
    return { status: 'success', spent, simulation: await simulate(client, row) };
  } catch (error) {
    return { status: 'failure', error: error as Error };
  }
}

function shouldSimulate(row: TrackedOperationRow, context: SettleContext): boolean {
  return (
    !permanentlyReverts(row) &&
    (row.simulation === undefined || context.nowSeconds - row.broadcastAt > context.refundResimulateAfterSeconds)
  );
}

function permanentlyReverts(row: TrackedOperationRow): boolean {
  return PERMANENT_REFUND_ERRORS.includes(row.simulation ?? '');
}

async function simulate(client: PublicClient, row: TrackedOperationRow): Promise<string> {
  try {
    await client.estimateGas({ account: SIMULATION_SENDER, to: row.target, data: row.calldata });
    return RUNS;
  } catch (error) {
    const reverted = error instanceof BaseError ? error.walk(isRevert) : null;
    if (reverted === null) {
      throw error;
    }
    return revertName((reverted as { data?: unknown }).data);
  }
}

function isRevert(error: unknown): boolean {
  return error instanceof ExecutionRevertedError || typeof (error as { data?: unknown }).data === 'string';
}

function revertName(data: unknown): string {
  if (typeof data !== 'string') {
    return 'execution reverted';
  }
  try {
    return decodeErrorResult({ abi: REVERT_ABI, data: data as Hex }).errorName;
  } catch {
    return data.slice(0, 10);
  }
}

function keepRow(
  row: TrackedOperationRow,
  read: { spent: boolean; simulation?: string },
  context: SettleContext,
): boolean {
  if (read.spent || read.simulation === REFUND_DONE_ERROR) {
    return false;
  }
  noteSimulation(row, read.simulation);
  return !expired(row, context.nowSeconds - row.firstSeen, context.rowTtlSeconds);
}

function noteSimulation(row: TrackedOperationRow, simulation: string | undefined): void {
  if (simulation !== undefined && simulation !== RUNS && simulation !== row.simulation) {
    log.warn(`refund operation ${row.l2TxHash} for ${row.target} of ${row.label} does not run (${simulation})`, {
      event: 'tracked_operation_reverts',
      portal: row.target,
      revert: simulation,
      l2TxHash: row.l2TxHash,
    });
  }
  row.simulation = simulation ?? row.simulation;
}

function reverts(row: TrackedOperationRow): boolean {
  return row.simulation !== undefined && row.simulation !== RUNS;
}

function expired(row: TrackedOperationRow, ageSeconds: number, ttlSeconds: number): boolean {
  if (ageSeconds <= ttlSeconds) {
    return false;
  }
  log.warn(`refund operation for ${row.target} of ${row.label} did not settle within the row TTL; dropping it`, {
    event: 'tracked_operation_row_expired',
    portal: row.target,
    l2TxHash: row.l2TxHash,
  });
  return true;
}

function capRows(state: TrackedOperationState): void {
  const rows = state.rows;
  const kept = new Set(keepFirst(rows, refundRank));
  for (const row of rows.filter(dropped => !kept.has(dropped))) {
    log.warn(`${row.label} tracks ${MAX_ROWS_PER_LABEL} refund rows; the check drops the row of ${row.l2TxHash}`, {
      event: 'tracked_operation_rows_capped',
      label: row.label,
      l2TxHash: row.l2TxHash,
    });
  }
  state.rows = rows.filter(row => kept.has(row));
}

function refundWaits(row: TrackedOperationRow): boolean {
  return row.simulation === RUNS || STUCK_REFUND_ERRORS.includes(row.simulation ?? '');
}

function refundTier(row: TrackedOperationRow): number {
  if (refundWaits(row)) {
    return 0;
  }
  return reverts(row) ? 2 : 1;
}

function refundRank(a: TrackedOperationRow, b: TrackedOperationRow): number {
  return refundTier(a) - refundTier(b) || a.firstSeen - b.firstSeen;
}

function keepFirst(
  rows: TrackedOperationRow[],
  rank: (a: TrackedOperationRow, b: TrackedOperationRow) => number,
): TrackedOperationRow[] {
  const counts = new Map<string, number>();
  return [...rows].sort(rank).filter(row => {
    const count = counts.get(row.label) ?? 0;
    counts.set(row.label, count + 1);
    return count < MAX_ROWS_PER_LABEL;
  });
}

function summarize(state: TrackedOperationState, labels: string[], nowSeconds: number): TrackedOperationStatsByLabel {
  return new Map(
    labels.map(label => {
      const ages = state.rows
        .filter(row => row.label === label && refundWaits(row))
        .map(row => Math.max(nowSeconds - row.broadcastAt, 0));
      return [label, { refundPending: ages.length, refundPendingOldestAgeSeconds: Math.max(0, ...ages) }];
    }),
  );
}

function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}
