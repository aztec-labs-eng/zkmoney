import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { describe, expect, test } from 'vitest';

import {
  MAINNET_CBBTC,
  MAINNET_CHAIN_ID,
  MAINNET_DAI,
  MAINNET_USDC,
  MAINNET_USDT,
  MAINNET_WBTC,
  MAINNET_WETH,
  NATIVE_ETH,
  depositPayoutTokenFor,
  depositTokensFor,
} from './deposit_tokens.js';

const SEPOLIA = 11_155_111n;
const TEST_TOKEN = EthAddress.fromString('0x1111111111111111111111111111111111111111');

describe('deposit tokens', () => {
  test('mainnet accepts the tokens that pay out in DAI or the portal underlying, other chains only the underlying', () => {
    expect(depositTokensFor(MAINNET_CHAIN_ID, MAINNET_DAI)).toEqual([MAINNET_DAI, MAINNET_USDC, MAINNET_USDT]);
    expect(depositTokensFor(MAINNET_CHAIN_ID, MAINNET_WBTC)).toEqual([
      MAINNET_WBTC,
      MAINNET_DAI,
      MAINNET_USDC,
      MAINNET_USDT,
      MAINNET_CBBTC,
    ]);
    expect(depositTokensFor(MAINNET_CHAIN_ID, MAINNET_WETH)).toEqual([
      MAINNET_WETH,
      MAINNET_DAI,
      MAINNET_USDC,
      MAINNET_USDT,
      NATIVE_ETH,
    ]);
    expect(depositTokensFor(SEPOLIA, TEST_TOKEN)).toEqual([TEST_TOKEN]);
  });

  test('a mainnet sweep of USDC or USDT pays out in DAI', () => {
    expect(depositPayoutTokenFor(MAINNET_CHAIN_ID, MAINNET_USDC).equals(MAINNET_DAI)).toBe(true);
    expect(depositPayoutTokenFor(MAINNET_CHAIN_ID, MAINNET_USDT).equals(MAINNET_DAI)).toBe(true);
  });

  test('a mainnet sweep of cbBTC pays out in WBTC, and a sweep of ETH in WETH', () => {
    expect(depositPayoutTokenFor(MAINNET_CHAIN_ID, MAINNET_CBBTC).equals(MAINNET_WBTC)).toBe(true);
    expect(depositPayoutTokenFor(MAINNET_CHAIN_ID, NATIVE_ETH).equals(MAINNET_WETH)).toBe(true);
  });

  test('every other sweep pays out in the sent token', () => {
    expect(depositPayoutTokenFor(MAINNET_CHAIN_ID, MAINNET_DAI).equals(MAINNET_DAI)).toBe(true);
    expect(depositPayoutTokenFor(SEPOLIA, TEST_TOKEN).equals(TEST_TOKEN)).toBe(true);
  });
});
