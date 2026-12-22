import { type Address, type Hex, type PublicClient, parseAbi } from 'viem';

import type { ResolverOperatorArg } from './account_metadata_registry.js';
import { AccountMetadataRegistryAbi } from './artifacts.js';
import { type BlockRange, chainOrder, readBlockRange } from './block_range.js';

export type HistoricalResolverOperator = {
  owner: Address;
  entry: ResolverOperatorArg;
  /** The operator's public key. Its SHA-256 is `entry.publicKeyHash`. */
  publicKey: Hex;
  blockNumber: bigint;
  logIndex: number;
};

/**
 * Reads complete operator entries, including entries that later writes replaced. It asks for the whole range in one
 * query. If the RPC refuses that query, it reads the range in chunks.
 */
export async function readResolverOperatorHistory(
  publicClient: PublicClient,
  registry: Address,
  range: BlockRange,
): Promise<HistoricalResolverOperator[]> {
  const logs = await readBlockRange(range, (fromBlock, toBlock) =>
    publicClient.getContractEvents({
      address: registry,
      abi: AccountMetadataRegistryAbi,
      eventName: 'ResolverOperatorUpdated',
      fromBlock,
      toBlock,
      strict: true,
    }),
  );
  return chainOrder(logs).map(log => ({
    owner: log.args.resolverOperator,
    entry: log.args.entry,
    publicKey: log.args.publicKey,
    blockNumber: log.blockNumber,
    logIndex: log.logIndex,
  }));
}

/**
 * `ResolverOperatorUpdated` as a registry from before shared secret commitments emits it: the entry holds the
 * operator's secp256k1 key, the ECDH counterparty of the account's shared secret salts.
 */
export const LEGACY_RESOLVER_OPERATOR_EVENT_ABI = parseAbi([
  'struct K1Point { uint256 x; uint256 y; }',
  'struct ResolverOperator { K1Point publicKey; bytes32 l2Address; string url; address oxidePortal; }',
  'event ResolverOperatorUpdated(address indexed resolverOperator, ResolverOperator entry)',
]);
