import { EthAddress } from '@aztec-labs/aztec.js/addresses';

import { MAINNET_USDC, MAINNET_USDT } from '@obsidion/l1-contracts/deposit_tokens.js';

import { describe, expect, it } from 'vitest';

import type { AcrossFees } from './across_api.js';
import {
  type AcrossBridgeQuoteArgs,
  type AcrossBridgeRoute,
  acrossEvmDestination,
  quoteAcrossBridge,
} from './across_bridge.js';

const DAI = 10n ** 18n;
const DAI_PER_INPUT_UNIT = 10n ** 12n;

const ROUTE: AcrossBridgeRoute = {
  acrossInputToken: EthAddress.fromString('0xdAC17F958D2ee523a2206206994597C13D831ec7'),
  destinationChainId: 42_161n,
  acrossOutputToken: EthAddress.fromString('0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9'),
  acrossOutputTokenDecimals: 6,
};

describe('acrossEvmDestination', () => {
  it('routes the mainnet Across input token to the native token on the chain', () => {
    expect(acrossEvmDestination('USDT', 'bnb')).toEqual({
      acrossInputToken: MAINNET_USDT,
      destinationChainId: 56n,
      acrossOutputToken: EthAddress.fromString('0x55d398326f99059fF775485246999027B3197955'),
      acrossOutputTokenDecimals: 18,
    });
    expect(acrossEvmDestination('USDC', 'bnb')).toEqual({
      acrossInputToken: MAINNET_USDC,
      destinationChainId: 56n,
      acrossOutputToken: EthAddress.fromString('0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d'),
      acrossOutputTokenDecimals: 18,
    });
  });

  it('lists only the chains of the Across input token', () => {
    // @ts-expect-error Across has no USDC route to Plasma.
    expect(() => acrossEvmDestination('USDC', 'plasma')).toThrow('Across has no USDC route to plasma');
  });
});

describe('quoteAcrossBridge', () => {
  const fees: AcrossFees = {
    // 0.01% capital fee plus the gas fee's share of the quoted amount.
    totalRelayFeePct: 100_000_000_000_000n + 3_656_800_000_000n,
    relayerGasFeePct: 3_656_800_000_000n,
    relayerGasFee: 9_142n,
    acrossOutputTokenDecimals: 6,
    minDeposit: 500_013n,
    maxDeposit: 236_016_543_303n,
  };

  it('adds the percentage fees at a 1:1 conversion, rounded up, to twice the gas fee', () => {
    expect(quoteAcrossBridge(quoteArgs(2_503n * DAI, 3n * DAI), fees).acrossFee).toBe(250_000n + 18_284n);
    expect(quoteAcrossBridge(quoteArgs(10_000_001n * DAI_PER_INPUT_UNIT), fees).acrossFee).toBe(1_001n + 18_284n);
  });

  it('receives the floor deposit less acrossFee, in Across output token units', () => {
    const args = { ...quoteArgs(100n * DAI, 1n * DAI), route: { ...ROUTE, acrossOutputTokenDecimals: 18 } };

    const quote = quoteAcrossBridge(args, { ...fees, acrossOutputTokenDecimals: 18 });

    expect(quote).toEqual({
      acrossFee: 9_900n + 18_284n,
      minReceived: (98_010_000n - 9_900n - 18_284n) * 10n ** 12n,
    });
  });

  it('rejects route decimals that differ from the Across output token', () => {
    expect(() => quoteAcrossBridge(quoteArgs(1_000n * DAI), { ...fees, acrossOutputTokenDecimals: 18 })).toThrow(
      "the route's acrossOutputTokenDecimals (6) must match Across (18)",
    );
  });

  it('rejects a Across input token that is not USDC or USDT on Ethereum', () => {
    const args = { ...quoteArgs(1_000n * DAI), route: { ...ROUTE, acrossInputToken: ROUTE.acrossOutputToken } };

    expect(() => quoteAcrossBridge(args, fees)).toThrow(
      `the route's acrossInputToken (${ROUTE.acrossOutputToken}) must be USDC or USDT on Ethereum`,
    );
    expect(() =>
      quoteAcrossBridge({ ...args, route: { ...ROUTE, acrossInputToken: MAINNET_USDC } }, fees),
    ).not.toThrow();
  });

  it('accepts a 1:1 deposit at the Across maxDeposit and rejects one unit more', () => {
    const args = quoteArgs(1_000n * DAI);

    expect(() => quoteAcrossBridge(args, { ...fees, maxDeposit: 1_000_000_000n })).not.toThrow();
    expect(() => quoteAcrossBridge(args, { ...fees, maxDeposit: 999_999_999n })).toThrow(
      'the deposit (1000000000) is above the Across maxDeposit (999999999)',
    );
  });

  it('accepts a floor deposit at the Across minDeposit and rejects one unit less', () => {
    const args = quoteArgs(1_000n * DAI);

    expect(() => quoteAcrossBridge(args, { ...fees, minDeposit: 990_000_000n })).not.toThrow();
    expect(() => quoteAcrossBridge(args, { ...fees, minDeposit: 990_000_001n })).toThrow(
      'the deposit at the conversion floor (990000000) is below the Across minDeposit (990000001)',
    );
  });

  it('pays the prover tip, the fee and the relayer tip before it converts', () => {
    const args = { ...quoteArgs(100n * DAI, 3n * DAI), proverTip: 1n * DAI, fee: 1n * DAI };

    expect(quoteAcrossBridge(args, fees)).toEqual(quoteAcrossBridge(quoteArgs(95n * DAI), fees));
  });

  it('rejects a relayer tip that leaves nothing to convert', () => {
    const args = { ...quoteArgs(100n * DAI, 98n * DAI), proverTip: 1n * DAI, fee: 1n * DAI };

    expect(() => quoteAcrossBridge(args, fees)).toThrow(
      `relayerTip (${98n * DAI}) must be below the funding of amount - proverTip - fee (${98n * DAI})`,
    );
  });

  it('rejects a Across output token with fewer decimals than the Across input token', () => {
    const args = { ...quoteArgs(1_000n * DAI), route: { ...ROUTE, acrossOutputTokenDecimals: 5 } };

    expect(() => quoteAcrossBridge(args, { ...fees, acrossOutputTokenDecimals: 5 })).toThrow(
      'acrossOutputTokenDecimals (5) must be at least 6',
    );
  });

  it('rejects a acrossFee that the floor deposit does not cover', () => {
    expect(() => quoteAcrossBridge(quoteArgs(1n * DAI), { ...fees, minDeposit: 0n, relayerGasFee: 495_000n })).toThrow(
      'the deposit at the conversion floor (990000) must be above acrossFee (990100), or the route reverts',
    );
  });
});

function quoteArgs(amount: bigint, relayerTip = 0n): AcrossBridgeQuoteArgs {
  return {
    amount,
    proverTip: 0n,
    fee: 0n,
    relayerTip,
    route: ROUTE,
  };
}
