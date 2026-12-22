import { MULTI_CALL_3_ADDRESS } from '@aztec-labs/ethereum/contracts';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { type PublicClient, multicall3Abi } from 'viem';

export const AGGREGATOR_V3_READ_ABI = [
  {
    type: 'function',
    name: 'latestRoundData',
    inputs: [],
    outputs: [
      { name: 'roundId', type: 'uint80' },
      { name: 'answer', type: 'int256' },
      { name: 'startedAt', type: 'uint256' },
      { name: 'updatedAt', type: 'uint256' },
      { name: 'answeredInRound', type: 'uint80' },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'decimals',
    inputs: [],
    outputs: [{ name: '', type: 'uint8' }],
    stateMutability: 'view',
  },
] as const;

export const ETH_USD_MAX_PRICE_AGE_SECONDS = 65n * 60n;

export const ETH_USD_FEED_BY_CHAIN_ID: Readonly<Record<string, `0x${string}`>> = {
  '1': '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419',
  '11155111': '0x694AA1769357215DE4FAC081bf1f309aDC325306',
};

export const ETH_USD_FEED_DECIMALS = 8n;

export type ChainlinkFeedClient = Pick<PublicClient, 'multicall'>;

export function priceFeedForChainId(chainId: bigint): EthAddress {
  return EthAddress.fromString(ETH_USD_FEED_BY_CHAIN_ID[chainId.toString()] ?? ETH_USD_FEED_BY_CHAIN_ID['1']!);
}

export function weiToUSD(wei: bigint, usdPerEth: bigint): bigint {
  const denominator = 10n ** ETH_USD_FEED_DECIMALS;
  return (wei * usdPerEth + denominator - 1n) / denominator;
}

export async function readUsdPerEth(client: ChainlinkFeedClient, feed: EthAddress): Promise<bigint> {
  const { answer, decimals } = await readUsdFeedAnswer(client, feed, ETH_USD_MAX_PRICE_AGE_SECONDS);
  if (decimals !== ETH_USD_FEED_DECIMALS) {
    throw new Error(`price feed ${feed} answers with ${decimals} decimals, not ${ETH_USD_FEED_DECIMALS}`);
  }
  return answer;
}

export async function readUsdFeedAnswer(
  client: ChainlinkFeedClient,
  feed: EthAddress,
  maxAgeSeconds: bigint,
): Promise<{ answer: bigint; decimals: bigint }> {
  const address = feed.toString();
  const [[, answer, , updatedAt], decimals, l1Timestamp] = await client.multicall({
    contracts: [
      { address, abi: AGGREGATOR_V3_READ_ABI, functionName: 'latestRoundData' },
      { address, abi: AGGREGATOR_V3_READ_ABI, functionName: 'decimals' },
      { address: MULTI_CALL_3_ADDRESS, abi: multicall3Abi, functionName: 'getCurrentBlockTimestamp' },
    ],
    allowFailure: false,
    multicallAddress: MULTI_CALL_3_ADDRESS,
  });
  if (answer <= 0n) {
    throw new Error(`price feed ${feed} answered ${answer}; refusing to price with it`);
  }

  const ageSeconds = l1Timestamp - updatedAt;
  if (ageSeconds > maxAgeSeconds) {
    throw new Error(`price feed ${feed} is stale: answer is ${ageSeconds}s old, max age is ${maxAgeSeconds}s`);
  }
  return { answer, decimals: BigInt(decimals) };
}
