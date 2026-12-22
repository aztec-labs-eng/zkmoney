import { HISTORICAL_BLOCK_COUNT } from '@aztec-labs/ethereum/l1-tx-utils';
import { sleep } from '@aztec-labs/foundation/sleep';

import { MAX_PRIORITY_FEE_WEI } from '@obsidion/core/constants';
import { MockV3AggregatorAbi } from '@obsidion/l1-contracts/abis/MockV3Aggregator.js';
import type { Address } from 'viem';

import type { AppRollupRoot } from '../rollup/rollup_setup.js';
import { waitForL1 } from './l1.js';
import { FEED_DECIMALS } from './price_feed_stub.js';

export async function setNextL1BaseFee(
  rollupSetup: AppRollupRoot,
  wei: bigint,
  opts: { mine?: boolean } = {},
): Promise<void> {
  const { eth } = rollupSetup.context.cheatCodes;
  if (opts.mine) {
    await eth.mine(HISTORICAL_BLOCK_COUNT - 1);
  }
  await eth.setNextBlockBaseFeePerGas(wei);
  if (opts.mine) {
    await eth.evmMine();
  }
}

export const QUIET_PRIORITY_FEE_PER_GAS = 10n ** 9n;

export const RELAYER_QUIET_PRIORITY_FEE_PER_GAS =
  QUIET_PRIORITY_FEE_PER_GAS < MAX_PRIORITY_FEE_WEI ? QUIET_PRIORITY_FEE_PER_GAS : MAX_PRIORITY_FEE_WEI;

const HOLD_POLL_MS = 100;

export async function holdL1BaseFee(rollupSetup: AppRollupRoot, wei: bigint): Promise<() => Promise<void>> {
  const { eth } = rollupSetup.context.cheatCodes;
  const { l1Client } = rollupSetup.context.deployL1ContractsValues;
  const pin = (fee: bigint) => eth.rpcCall('anvil_setNextBlockBaseFeePerGas', [fee.toString()]);

  let lastBlock = await l1Client.getBlockNumber({ cacheTime: 0 });
  await pin(wei);
  let stopped = false;
  const holding = (async () => {
    while (!stopped) {
      const latest = await l1Client.getBlock({ blockTag: 'latest' });
      if (latest.number !== lastBlock) {
        lastBlock = latest.number;
        await pin(wei);
      }
      await sleep(HOLD_POLL_MS);
    }
  })();
  holding.catch(() => {});
  return async () => {
    stopped = true;
    await holding;
    const latest = await l1Client.getBlock({ blockTag: 'latest' });
    await pin(latest.baseFeePerGas!);
  };
}

export const PINNED_BASE_FEE_TX_FEES = { maxFeePerGas: 1_000n * 10n ** 9n, maxPriorityFeePerGas: 0n };

export async function setEthUsdPrice(rollupSetup: AppRollupRoot, answer: bigint): Promise<void> {
  const { l1Client } = rollupSetup.context.deployL1ContractsValues;
  const hash = await l1Client.writeContract({
    address: rollupSetup.priceFeed.toString() as Address,
    abi: MockV3AggregatorAbi,
    functionName: 'setAnswer',
    args: [answer],
    ...PINNED_BASE_FEE_TX_FEES,
  });
  await waitForL1(l1Client, hash);
}

export const FLOOR_CLEARING_ETH_USD = 10n ** BigInt(FEED_DECIMALS - 3);
