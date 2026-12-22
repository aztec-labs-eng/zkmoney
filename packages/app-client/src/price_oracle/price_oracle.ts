import type { EthAddress } from '@aztec-labs/foundation/eth-address';

export const USD_DECIMALS = 18;

const USD_SCALE = 10n ** BigInt(USD_DECIMALS);

export interface TokenPrice {
  usdPerToken: bigint;
  decimals: number;
}

export interface PriceOracle {
  getEthPrice(): Promise<bigint>;
  getTokenPrice(token: EthAddress): Promise<TokenPrice>;
}

export interface TokenPriceSource {
  supports(token: EthAddress): Promise<boolean>;
  getTokenPrice(token: EthAddress): Promise<TokenPrice>;
}

export async function assertTokenPriced(source: Pick<TokenPriceSource, 'supports'>, token: EthAddress): Promise<void> {
  const supported = await source.supports(token);
  if (!supported) {
    throw new Error(`token ${token} has no price source`);
  }
}

export function weiToUsd(wei: bigint, ethPrice: bigint): bigint {
  return (wei * ethPrice + USD_SCALE - 1n) / USD_SCALE;
}

export function tokenToUsd(amount: bigint, price: TokenPrice): bigint {
  return (amount * price.usdPerToken) / 10n ** BigInt(price.decimals);
}

export type Rounding = 'up' | 'down';

export function tokenUnitsPerEth(ethPrice: bigint, price: TokenPrice, rounding: Rounding = 'up'): bigint {
  if (price.usdPerToken <= 0n) {
    throw new Error(`refusing to price gas in a token worth ${price.usdPerToken} USD`);
  }
  const scaled = ethPrice * 10n ** BigInt(price.decimals);
  const remainder = rounding === 'up' ? price.usdPerToken - 1n : 0n;
  return (scaled + remainder) / price.usdPerToken;
}

export async function readTokenUnitsPerEth(
  oracle: PriceOracle,
  token: EthAddress,
  rounding: Rounding = 'up',
): Promise<bigint> {
  const [ethPrice, tokenPrice] = await Promise.all([oracle.getEthPrice(), oracle.getTokenPrice(token)]);
  return tokenUnitsPerEth(ethPrice, tokenPrice, rounding);
}
