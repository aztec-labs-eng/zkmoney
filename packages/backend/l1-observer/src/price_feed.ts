import { ETH_USD_FEED_BY_CHAIN_ID, ETH_USD_MAX_PRICE_AGE_SECONDS } from '@obsidion/core/constants';

import { type Address, type PublicClient, erc20Abi, parseAbi } from 'viem';

const PRICE_FEED_ABI = parseAbi([
  'function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)',
  'function decimals() view returns (uint8)',
]);

/**
 * The base units of each token that one ETH buys, with each token at one USD. A token whose decimals cannot be read has
 * no entry.
 */
export async function readTokenWeiPerEth(
  client: PublicClient,
  { chainId, tokens }: { chainId: number; tokens: Address[] },
  nowSeconds: bigint,
): Promise<Map<Address, bigint>> {
  const feed = ETH_USD_FEED_BY_CHAIN_ID[chainId];
  if (feed === undefined) {
    throw new Error(`no ETH/USD price feed is known for chain ${chainId}`);
  }
  const [[, answer, , updatedAt], feedDecimals, tokenDecimals] = await Promise.all([
    client.readContract({ address: feed, abi: PRICE_FEED_ABI, functionName: 'latestRoundData' }),
    client.readContract({ address: feed, abi: PRICE_FEED_ABI, functionName: 'decimals' }),
    Promise.allSettled(
      tokens.map(address => client.readContract({ address, abi: erc20Abi, functionName: 'decimals' })),
    ),
  ]);
  if (answer <= 0n || updatedAt > nowSeconds || nowSeconds - updatedAt > ETH_USD_MAX_PRICE_AGE_SECONDS) {
    throw new Error(`the price feed ${feed} answer is not positive or is stale`);
  }
  return new Map(
    tokens.flatMap((token, index) => {
      const decimals = tokenDecimals[index];
      return decimals.status === 'fulfilled'
        ? [[token, (answer * 10n ** BigInt(decimals.value)) / 10n ** BigInt(feedDecimals)] as const]
        : [];
    }),
  );
}
