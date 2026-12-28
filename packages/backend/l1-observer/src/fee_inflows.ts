import { type Address, type PublicClient, formatUnits, maxUint256, parseAbi, parseAbiItem } from 'viem';

import { type CheckResult, type Deadline, type LabelFailure, labelFailure } from './checks.js';
import { feeAssetAmount } from './fee_asset.js';
import { readTokenMetadata } from './l1_stats.js';

const BLOCKS_PER_QUERY = 2_000n;

const TRANSFER_EVENT = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');

const THRESHOLD_SETTER_ABI = parseAbi([
  'function quote() view returns (uint256)',
  'function TARGET_USD() view returns (uint256)',
]);

/** The unit of the threshold setter's `TARGET_USD`: one USD. */
const USD = 10n ** 18n;

/** The setter's quote while the rollup or a price feed allows no conversion. */
const CLOSED_QUOTE = maxUint256;

/** Where the fees of a label arrive: the jar takes them in `jarTokens`, and their conversion pays the FeeSplitter. */
export interface FeeSource {
  label: string;
  jar: Address;
  jarTokens: Address[];
  feeSplitter: Address;
  feeAsset: Address;
  thresholdSetter: Address;
}

/** The transfers into one address since its first scan. */
export interface SinkState {
  cursor: string;
  /** The amount received of each token, by lowercase token address. */
  received: Record<string, string>;
}

export interface TokenInflow {
  symbol: string;
  amount: number;
}

export interface FeeInflows {
  /** What the fee jar received of each token. */
  jar: TokenInflow[];
  /** What the FeeSplitter received, in fee asset. It includes a deposit that is not a converted fee. */
  feeSplitter: number;
  /** The fee asset that one USD buys at the jar's price feeds. Absent while they allow no conversion. */
  feeAssetPerUsd?: number;
}

/** Adds the finalized transfers into each jar and FeeSplitter to `state`, and returns the totals of each label. */
export async function updateFeeInflows(args: {
  client: PublicClient;
  sources: FeeSource[];
  state: Record<string, SinkState>;
  finalized: bigint;
  latest: bigint;
  deadline: Deadline;
}): Promise<CheckResult<Map<string, FeeInflows>>> {
  const { client, sources, state } = args;
  const failed = new Map<string, Error>();
  for (const [sink, tokens] of sinksOf(sources)) {
    try {
      await scanSink({ client, sink, tokens, state, finalized: args.finalized, deadline: args.deadline });
    } catch (error) {
      failed.set(sink.toLowerCase(), error as Error);
    }
  }
  const value = new Map<string, FeeInflows>();
  const failures: LabelFailure[] = [];
  for (const source of sources) {
    try {
      const error = failed.get(source.jar.toLowerCase()) ?? failed.get(source.feeSplitter.toLowerCase());
      if (error !== undefined) {
        throw error;
      }
      value.set(source.label, await summarize(client, source, state, args.latest));
    } catch (error) {
      failures.push(labelFailure(source.label, error));
    }
  }
  return { value, failures };
}

/** Lists each jar and FeeSplitter once, with every token that a label counts into it. */
function sinksOf(sources: FeeSource[]): Map<Address, Address[]> {
  const sinks = new Map<Address, Address[]>();
  const add = (sink: Address, tokens: Address[]) =>
    sinks.set(sink, [...new Set([...(sinks.get(sink) ?? []), ...tokens])]);
  for (const source of sources) {
    add(source.jar, source.jarTokens);
    add(source.feeSplitter, [source.feeAsset]);
  }
  return sinks;
}

async function scanSink(scan: {
  client: PublicClient;
  sink: Address;
  tokens: Address[];
  state: Record<string, SinkState>;
  finalized: bigint;
  deadline: Deadline;
}): Promise<void> {
  // The first scan starts at the finalized block, so the totals count from the first run.
  const totals = (scan.state[scan.sink.toLowerCase()] ??= { cursor: scan.finalized.toString(), received: {} });
  while (BigInt(totals.cursor) < scan.finalized && !scan.deadline.stopScan) {
    const fromBlock = BigInt(totals.cursor) + 1n;
    const toBlock = min(fromBlock + BLOCKS_PER_QUERY - 1n, scan.finalized);
    const logs = await scan.client.getLogs({
      address: scan.tokens,
      event: TRANSFER_EVENT,
      args: { to: scan.sink },
      fromBlock,
      toBlock,
      strict: true,
    });
    for (const entry of logs) {
      const token = entry.address.toLowerCase();
      totals.received[token] = (BigInt(totals.received[token] ?? '0') + entry.args.value).toString();
    }
    totals.cursor = toBlock.toString();
  }
}

async function summarize(
  client: PublicClient,
  source: FeeSource,
  state: Record<string, SinkState>,
  blockNumber: bigint,
): Promise<FeeInflows> {
  const received = (sink: Address, token: Address) =>
    BigInt(state[sink.toLowerCase()]?.received[token.toLowerCase()] ?? '0');
  const [tokens, feeAssetPerUsd] = await Promise.all([
    Promise.all(source.jarTokens.map(token => readTokenMetadata({ client, token, blockNumber }))),
    readFeeAssetPerUsd(client, source.thresholdSetter, blockNumber),
  ]);
  return {
    jar: tokens.map(token => ({
      symbol: token.symbol,
      amount: Number(formatUnits(received(source.jar, token.address), token.decimals)),
    })),
    feeSplitter: feeAssetAmount(received(source.feeSplitter, source.feeAsset)),
    feeAssetPerUsd,
  };
}

async function readFeeAssetPerUsd(
  client: PublicClient,
  thresholdSetter: Address,
  blockNumber: bigint,
): Promise<number | undefined> {
  const setter = { address: thresholdSetter, abi: THRESHOLD_SETTER_ABI, blockNumber } as const;
  const [quote, targetUsd] = await Promise.all([
    client.readContract({ ...setter, functionName: 'quote' }),
    client.readContract({ ...setter, functionName: 'TARGET_USD' }),
  ]);
  return quote === CLOSED_QUOTE ? undefined : feeAssetAmount((quote * USD) / targetUsd);
}

function min(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}
