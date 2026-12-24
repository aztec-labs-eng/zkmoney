import { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { type EventCursor, getPublicEvents } from '@aztec-labs/aztec.js/events';
import { BlockNumber } from '@aztec-labs/foundation/branded-types';
import { createLogger } from '@aztec-labs/foundation/log';
import type { BlockHash } from '@aztec-labs/stdlib/block';
import type { TxHash } from '@aztec-labs/stdlib/tx';

import { RelayExecutorAbi, RelayVaultAbi } from '@aztec-relay/l1-contracts';
import {
  type MessageDomain,
  type RelayRequest,
  computeRequestId,
  decodeRelayRequests,
  maxCost,
  requestMessageLeaf,
  toRelayRequest,
} from '@aztec-relay/relay-lib';

import {
  type Address,
  type GetLogsReturnType,
  type Hex,
  type PublicClient,
  getAbiItem,
  isAddressEqual,
  zeroAddress,
} from 'viem';

import { type ObserverNode, readBlock } from './aztec_node.js';
import type { Deadline } from './checks.js';
import { feeAssetAmount } from './fee_asset.js';
import { multicallInChunks, resultOf } from './multicall.js';
import { RELAY_LEDGER_DEBIT_SELECTOR, RELAY_REQUESTED_EVENT } from './relay_ledger.js';

const log = createLogger('oxide:l1-observer:relay-requests');

const BLOCKS_PER_QUERY = 2_000n;

const VAULT_EVENTS = [
  getAbiItem({ abi: RelayVaultAbi, name: 'Claimed' }),
  getAbiItem({ abi: RelayVaultAbi, name: 'Refunded' }),
  getAbiItem({ abi: RelayVaultAbi, name: 'LatencyTipPaid' }),
] as const;

type VaultLog = GetLogsReturnType<undefined, typeof VAULT_EVENTS, true, bigint, bigint>[number];

type AmountField =
  | 'gasLimit'
  | 'maxAztecPerGas'
  | 'maxPriorityAztecPerGas'
  | 'relayTip'
  | 'deadline'
  | 'latencyTip'
  | 'latencyDeadline';

/** A request as the state stores it: its amounts and times are decimal strings. */
export type StoredRequest = Omit<RelayRequest, AmountField> & Record<AmountField, string>;

export interface L1Block {
  number: bigint;
  timestamp: bigint;
}

/** A relay deployment, and the apps whose requests the check follows. */
export interface RelayLedger {
  ledger: string;
  vault: Address;
  executor: Address;
  apps: string[];
}

export interface RequestRow {
  id: Hex;
  request: StoredRequest;
  l2TxHash: string;
  l2BlockNumber: number;
  l2BlockHash: string;
  requestedAt: number;
  /** What a finalized L1 block shows: a receipt, or a passed deadline without one. */
  outcome?: 'run' | 'expired';
}

/** Counts of final observations of one app's requests. */
export interface AppTotals {
  requested: number;
  run: number;
  claimed: number;
  expired: number;
  refunded: number;
  /** What the vault paid to relayers and provers, in the smallest unit of the fee asset. */
  cost: string;
}

export interface LedgerState {
  /** The L2 block up to which the requests are proven and counted. */
  cursor: number;
  /** The block number of each tx above the cursor whose requests are rows, by tx hash and block hash. */
  scannedTxs: Record<string, number>;
  /** The L1 block up to which the vault's events are applied. */
  vaultCursor: string;
  /** The requests that the vault has not settled. */
  requests: RequestRow[];
  totals: Record<string, AppTotals>;
}

export interface RelayRequestStats {
  requested: number;
  run: number;
  claimed: number;
  expired: number;
  refunded: number;
  /** Requests without a receipt whose deadline has not passed. */
  pending: number;
  /** The age of the oldest pending request that needs no proof to run. A request with a precondition waits for one. */
  pendingOldestAgeSeconds: number;
  /** Requests whose deadline passed without a receipt, and that no refund has returned. */
  unrefunded: number;
  /** The max cost of the requests that the vault has not settled, in fee asset. */
  locked: number;
  /** What the vault paid to relayers and provers, in fee asset. */
  cost: number;
}

/**
 * Follows the requests of `relay.apps` from their L2 tx to their settlement in the vault, and returns the stats of
 * each app. `state` keeps the open requests and the totals between runs.
 */
export async function updateRelayRequests(args: {
  client: PublicClient;
  node: ObserverNode;
  relay: RelayLedger;
  chainId: number;
  state: Record<string, LedgerState>;
  finalized: L1Block;
  latest: L1Block;
  nowSeconds: number;
  deadline: Deadline;
}): Promise<Map<string, RelayRequestStats>> {
  const { client, node, relay, finalized, latest, deadline } = args;
  const [proven, tip, domain] = await Promise.all([
    readBlock(node, 'proven'),
    readBlock(node, 'proposed'),
    readMessageDomain(client, relay, args.chainId),
  ]);
  // The first scan starts at the proven tip: the node drops the payload of a tx once the tx is finalized.
  const state = (args.state[relay.ledger] ??= {
    cursor: proven.blockNumber,
    scannedTxs: {},
    vaultCursor: finalized.number.toString(),
    requests: [],
    totals: {},
  });
  const scan = { node, relay, domain, state, proven: proven.blockNumber, tip: tip.blockNumber, deadline };
  const scanned = await scanRequests(scan);
  const undecided = state.requests.filter(row => row.outcome === undefined);
  const [finalReceipts, latestReceipts] = await Promise.all([
    readReceipts(
      client,
      relay.executor,
      undecided.filter(row => row.l2BlockNumber <= state.cursor),
      finalized.number,
    ),
    readReceipts(client, relay.executor, undecided, latest.number),
  ]);
  markOutcomes(state, finalReceipts, finalized.timestamp);
  // A tip at or after the finalized L1 block means the node holds every L2 block that L1 held at that block, so each
  // request that the vault settled by then is a row.
  if (scanned && tip.timestamp >= finalized.timestamp) {
    await settleRequests({ client, vault: relay.vault, state, finalized: finalized.number, deadline });
  }
  return summarize(state, relay.apps, { receipts: latestReceipts, timestamp: latest.timestamp }, args.nowSeconds);
}

async function readMessageDomain(client: PublicClient, relay: RelayLedger, chainId: number): Promise<MessageDomain> {
  const vault = { address: relay.vault, abi: RelayVaultAbi } as const;
  const [rollupVersion, ledger, executor] = await Promise.all([
    client.readContract({ ...vault, functionName: 'VERSION' }),
    client.readContract({ ...vault, functionName: 'LEDGER' }),
    client.readContract({ ...vault, functionName: 'EXECUTOR' }),
  ]);
  if (ledger.toLowerCase() !== relay.ledger || !isAddressEqual(executor, relay.executor)) {
    throw new Error(
      `relay vault ${relay.vault} serves ledger ${ledger} through executor ${executor}, not ${relay.ledger} through ${relay.executor}`,
    );
  }
  return {
    ledger: AztecAddress.fromStringUnsafe(relay.ledger),
    vault: relay.vault,
    rollupVersion,
    chainId: BigInt(chainId),
  };
}

interface RequestScan {
  node: ObserverNode;
  relay: RelayLedger;
  domain: MessageDomain;
  state: LedgerState;
  proven: number;
  tip: number;
  deadline: Deadline;
}

interface RequestTx {
  key: string;
  hash: TxHash;
  blockNumber: number;
  blockHash: BlockHash;
}

/** Reads the requests above the cursor and moves the cursor to the proven tip. Returns false while a tx is unread. */
async function scanRequests(scan: RequestScan): Promise<boolean> {
  const { state, proven, tip } = scan;
  const txs = tip > state.cursor ? await requestTxs(scan) : [];
  const inChain = new Set(txs.map(tx => tx.key));
  // A block above the cursor can still be replaced, and its requests leave with it.
  state.requests = state.requests.filter(
    row => row.l2BlockNumber <= state.cursor || inChain.has(txKey(row.l2TxHash, row.l2BlockHash)),
  );
  state.scannedTxs = Object.fromEntries(Object.entries(state.scannedTxs).filter(([key]) => inChain.has(key)));
  let readTo = Math.min(proven, tip);
  let complete = true;
  for (const tx of txs) {
    if (tx.key in state.scannedTxs) {
      continue;
    }
    if (scan.deadline.stopScan) {
      log.warn(`relay request scan of ${scan.relay.ledger} stopped at the scan deadline; the next run continues`, {
        event: 'relay_request_scan_stopped',
        l2BlockNumber: tx.blockNumber,
      });
      readTo = Math.min(readTo, tx.blockNumber - 1);
      complete = false;
      break;
    }
    const rows = await readRequests(scan, tx);
    if (rows === undefined && tx.blockNumber > proven) {
      log.info(`relay request tx ${tx.hash.toString()} is not readable yet; the next run reads it again`);
      complete = false;
      continue;
    }
    if (rows === undefined) {
      log.warn('the node no longer holds a tx with relay requests; the check does not count them', {
        event: 'relay_request_tx_unavailable',
        l2TxHash: tx.hash.toString(),
        l2BlockNumber: tx.blockNumber,
      });
    } else {
      state.requests.push(...rows);
    }
    state.scannedTxs[tx.key] = tx.blockNumber;
  }
  const cursor = Math.max(state.cursor, readTo);
  for (const row of state.requests) {
    if (row.l2BlockNumber > state.cursor && row.l2BlockNumber <= cursor) {
      totalsOf(state, row.request.app).requested += 1;
    }
  }
  state.cursor = cursor;
  state.scannedTxs = Object.fromEntries(Object.entries(state.scannedTxs).filter(([, block]) => block > cursor));
  return complete;
}

/** Lists the txs with a request event above the cursor, in block order. */
async function requestTxs(scan: RequestScan): Promise<RequestTx[]> {
  const txs = new Map<string, RequestTx>();
  let afterEvent: EventCursor | undefined;
  do {
    const { events, nextCursor } = await getPublicEvents(scan.node, RELAY_REQUESTED_EVENT, {
      contractAddress: scan.domain.ledger,
      fromBlock: BlockNumber(scan.state.cursor + 1),
      toBlock: BlockNumber(scan.tip + 1),
      afterEvent,
    });
    for (const { metadata } of events) {
      const key = txKey(metadata.txHash.toString(), metadata.l2BlockHash.toString());
      txs.set(key, {
        key,
        hash: metadata.txHash,
        blockNumber: metadata.l2BlockNumber,
        blockHash: metadata.l2BlockHash,
      });
    }
    afterEvent = nextCursor;
  } while (afterEvent !== undefined);
  return [...txs.values()].sort((a, b) => a.blockNumber - b.blockNumber);
}

function txKey(txHash: string, blockHash: string): string {
  return `${txHash}:${blockHash}`;
}

/** Reads the requests of the followed apps from a tx. Returns nothing if the node cannot give the tx in its block. */
async function readRequests(scan: RequestScan, tx: RequestTx): Promise<RequestRow[] | undefined> {
  const { node, relay, domain } = scan;
  const [payload, receipt, block] = await Promise.all([
    node.getTxByHash(tx.hash),
    node.getTxReceipt(tx.hash, { includeTxEffect: true }),
    node.getBlockData(tx.blockHash),
  ]);
  const effect = receipt.isMined() && receipt.blockHash.equals(tx.blockHash) ? receipt.txEffect : undefined;
  if (effect === undefined || block === undefined) {
    if (tx.blockNumber <= scan.proven) {
      throw new Error(`the node does not report tx ${tx.hash.toString()} in its proven block ${tx.blockNumber}`);
    }
    return undefined;
  }
  if (payload === undefined) {
    return undefined;
  }
  const rows: RequestRow[] = [];
  for (const { app, params } of decodeRelayRequests(payload, domain.ledger, RELAY_LEDGER_DEBIT_SELECTOR)) {
    const request = toRelayRequest(app, params);
    if (!relay.apps.includes(request.app)) {
      continue;
    }
    const id = computeRequestId(request);
    const leaf = requestMessageLeaf(id, domain);
    // The payload is trusted only if the tx sent the message of the request that it describes.
    if (!effect.l2ToL1Msgs.some(message => message.equals(leaf))) {
      log.warn('a tx carries a relay payload without its request message; the check ignores it', {
        event: 'relay_request_unverified',
        l2TxHash: tx.hash.toString(),
      });
      continue;
    }
    rows.push({
      id,
      request: storedRequest(request),
      l2TxHash: tx.hash.toString(),
      l2BlockNumber: tx.blockNumber,
      l2BlockHash: tx.blockHash.toString(),
      requestedAt: Number(block.header.globalVariables.timestamp),
    });
  }
  return rows;
}

async function readReceipts(
  client: PublicClient,
  executor: Address,
  rows: RequestRow[],
  blockNumber: bigint,
): Promise<Map<Hex, boolean>> {
  const reads = await multicallInChunks<readonly [Address, bigint]>(
    client,
    rows.map(row => ({ address: executor, abi: RelayExecutorAbi, functionName: 'receipts', args: [row.id] })),
    blockNumber,
  );
  return new Map(rows.map((row, index) => [row.id, !isAddressEqual(resultOf(reads[index])[0], zeroAddress)]));
}

/** Records what the finalized L1 block shows for each request it was read for. The executor runs none after its deadline. */
function markOutcomes(state: LedgerState, receipts: Map<Hex, boolean>, finalizedAt: bigint): void {
  for (const row of state.requests) {
    const run = receipts.get(row.id);
    if (run === true) {
      row.outcome = 'run';
      totalsOf(state, row.request.app).run += 1;
    } else if (run === false && BigInt(row.request.deadline) < finalizedAt) {
      row.outcome = 'expired';
      totalsOf(state, row.request.app).expired += 1;
      log.warn(`relay request ${row.id} expired without a receipt; a refund returns its cost to the app`, {
        event: 'relay_request_expired',
        requestId: row.id,
        l2TxHash: row.l2TxHash,
        request: row.request,
      });
    }
  }
}

/** Applies the vault's claims and refunds up to the finalized block, and drops the requests that they settle. */
async function settleRequests(scan: {
  client: PublicClient;
  vault: Address;
  state: LedgerState;
  finalized: bigint;
  deadline: Deadline;
}): Promise<void> {
  const { state } = scan;
  while (BigInt(state.vaultCursor) < scan.finalized && !scan.deadline.stopScan) {
    const fromBlock = BigInt(state.vaultCursor) + 1n;
    const toBlock = min(fromBlock + BLOCKS_PER_QUERY - 1n, scan.finalized);
    const logs = await scan.client.getLogs({
      address: scan.vault,
      events: VAULT_EVENTS,
      fromBlock,
      toBlock,
      strict: true,
    });
    logs.sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex);
    // The vault settles only a proven request. The scan waits at a request that the node does not report proven yet.
    const waitAt = logs.find(entry => isAboveCursor(state, entry.args.requestId))?.blockNumber;
    const tips = new Map<Hex, LatencyTip>();
    for (const entry of logs) {
      if (waitAt !== undefined && entry.blockNumber >= waitAt) {
        break;
      }
      applyVaultLog(state, entry, tips);
    }
    if (waitAt !== undefined) {
      state.vaultCursor = (waitAt - 1n).toString();
      return;
    }
    state.vaultCursor = toBlock.toString();
  }
}

function isAboveCursor(state: LedgerState, id: Hex): boolean {
  return state.requests.some(row => row.id === id && row.l2BlockNumber > state.cursor);
}

interface LatencyTip {
  prover: Address;
  amount: bigint;
}

/** The vault emits the latency tip of a request before its claim or refund, in the same tx. */
function applyVaultLog(state: LedgerState, entry: VaultLog, tips: Map<Hex, LatencyTip>): void {
  const { requestId } = entry.args;
  if (entry.eventName === 'LatencyTipPaid') {
    tips.set(requestId, { prover: entry.args.prover, amount: entry.args.amount });
    return;
  }
  const index = state.requests.findIndex(row => row.id === requestId);
  if (index === -1) {
    return;
  }
  const [row] = state.requests.splice(index, 1);
  const totals = totalsOf(state, row.request.app);
  const tip = tips.get(requestId);
  if (entry.eventName === 'Claimed') {
    // The payment of a relayer that also earned the latency tip includes it.
    const tipToProver = tip !== undefined && !isAddressEqual(tip.prover, entry.args.relayer) ? tip.amount : 0n;
    totals.claimed += 1;
    totals.cost = (BigInt(totals.cost) + entry.args.payment + tipToProver).toString();
  } else {
    totals.refunded += 1;
    totals.cost = (BigInt(totals.cost) + (tip?.amount ?? 0n)).toString();
  }
}

function summarize(
  state: LedgerState,
  apps: string[],
  latest: { receipts: Map<Hex, boolean>; timestamp: bigint },
  nowSeconds: number,
): Map<string, RelayRequestStats> {
  return new Map(
    apps.map(app => {
      const rows = state.requests.filter(row => row.request.app === app);
      const waiting = rows.filter(row => row.outcome === undefined && latest.receipts.get(row.id) === false);
      const pending = waiting.filter(row => BigInt(row.request.deadline) >= latest.timestamp);
      const runnable = pending.filter(row => !row.request.hasPrecondition);
      const expired = rows.filter(row => row.outcome === 'expired');
      const { cost, ...counts } = state.totals[app] ?? emptyTotals();
      const stats: RelayRequestStats = {
        ...counts,
        pending: pending.length,
        pendingOldestAgeSeconds:
          runnable.length === 0 ? 0 : Math.max(nowSeconds - Math.min(...runnable.map(row => row.requestedAt)), 0),
        unrefunded: expired.length + waiting.length - pending.length,
        locked: feeAssetAmount(rows.reduce((total, row) => total + maxCost(relayRequestOf(row.request)), 0n)),
        cost: feeAssetAmount(BigInt(cost)),
      };
      return [app, stats];
    }),
  );
}

function totalsOf(state: LedgerState, app: string): AppTotals {
  return (state.totals[app] ??= emptyTotals());
}

function emptyTotals(): AppTotals {
  return { requested: 0, run: 0, claimed: 0, expired: 0, refunded: 0, cost: '0' };
}

function storedRequest(request: RelayRequest): StoredRequest {
  return {
    ...request,
    gasLimit: request.gasLimit.toString(),
    maxAztecPerGas: request.maxAztecPerGas.toString(),
    maxPriorityAztecPerGas: request.maxPriorityAztecPerGas.toString(),
    relayTip: request.relayTip.toString(),
    deadline: request.deadline.toString(),
    latencyTip: request.latencyTip.toString(),
    latencyDeadline: request.latencyDeadline.toString(),
  };
}

function relayRequestOf(stored: StoredRequest): RelayRequest {
  return {
    ...stored,
    gasLimit: BigInt(stored.gasLimit),
    maxAztecPerGas: BigInt(stored.maxAztecPerGas),
    maxPriorityAztecPerGas: BigInt(stored.maxPriorityAztecPerGas),
    relayTip: BigInt(stored.relayTip),
    deadline: BigInt(stored.deadline),
    latencyTip: BigInt(stored.latencyTip),
    latencyDeadline: BigInt(stored.latencyDeadline),
  };
}

function min(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}
