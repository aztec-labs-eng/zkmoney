import { formatUnits } from 'viem';

/** The decimals of the fee asset on L1, and of the fee juice and the relay balances that it backs on L2. */
const FEE_ASSET_DECIMALS = 18;

/** Converts an amount of the fee asset from its smallest unit to whole tokens. */
export function feeAssetAmount(amount: bigint): number {
  return Number(formatUnits(amount, FEE_ASSET_DECIMALS));
}
