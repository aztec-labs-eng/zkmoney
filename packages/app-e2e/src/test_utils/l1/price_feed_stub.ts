import { deployL1Contract } from '@aztec-labs/ethereum/deploy-l1-contract';
import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import type { EthAddress } from '@aztec-labs/foundation/eth-address';

import { priceFeedForChainId } from '@obsidion/app-client/eth_usd_price_feed.js';
import { MockV3AggregatorAbi, MockV3AggregatorBytecode } from '@obsidion/l1-contracts/abis/MockV3Aggregator.js';
import { type Address, type Hex, numberToHex } from 'viem';

export const FEED_DECIMALS = 8;

export const feedAnswer = (ethUsd: bigint): bigint => ethUsd * 10n ** BigInt(FEED_DECIMALS);

export const FEED_ANSWER = feedAnswer(2_000n);

const CONSTRUCTOR_SLOTS = [0n, 1n];

export async function installPriceFeedStub(
  l1Client: ExtendedViemWalletClient,
  { keepExisting = false }: { keepExisting?: boolean } = {},
): Promise<EthAddress> {
  if (!l1Client.chain) {
    throw new Error('L1 client does not expose a chain, so the feed address cannot be resolved');
  }
  const feed = priceFeedForChainId(BigInt(l1Client.chain.id));
  const feedAddress = feed.toString() as Address;
  if (keepExisting && (await l1Client.getCode({ address: feedAddress }))) {
    return feed;
  }

  const { address } = await deployL1Contract(l1Client, MockV3AggregatorAbi, MockV3AggregatorBytecode, [
    FEED_DECIMALS,
    FEED_ANSWER,
  ]);
  const deployed = address.toString() as Address;

  const runtime = await l1Client.getCode({ address: deployed });
  await l1Client.request({ method: 'anvil_setCode' as any, params: [feedAddress, runtime] as any });
  for (const slot of CONSTRUCTOR_SLOTS) {
    const key = numberToHex(slot, { size: 32 });
    const value = await l1Client.getStorageAt({ address: deployed, slot: key });
    await l1Client.request({ method: 'anvil_setStorageAt' as any, params: [feedAddress, key, value as Hex] as any });
  }

  return feed;
}
