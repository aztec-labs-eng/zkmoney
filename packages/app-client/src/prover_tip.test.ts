import { describe, expect, it } from 'vitest';

import { quoteProverTip } from './prover_tip.js';

// 10 gwei at 2_000 USD per ETH keeps every figure below on whole cents.
const base = { gasPriceWei: 10n * 10n ** 9n, usdPerEth: 2_000n * 10n ** 8n, checkpointCount: 1n };

/** 18-decimal USD from dollars and cents. */
const usd = (dollars: bigint, cents: bigint): bigint => dollars * 10n ** 18n + cents * 10n ** 16n;

describe('quoteProverTip', () => {
  it('asks for the gas of a proof of one checkpoint and of the claim of its tip', () => {
    // 1_537_000 gas for the proof and 190_000 for the claim: 0.01727 ETH.
    expect(quoteProverTip(base)).toBe(usd(34n, 54n));
  });

  it('asks for 0.74 USD more with each further checkpoint that the proof covers', () => {
    expect(quoteProverTip({ ...base, checkpointCount: 2n })).toBe(usd(34n, 54n) + usd(0n, 74n));
    expect(quoteProverTip({ ...base, checkpointCount: 32n })).toBe(usd(34n, 54n) + 31n * usd(0n, 74n));
  });

  it('rounds up', () => {
    // 1_727_000 wei at 2_000.00000001 USD per ETH is 3_454_000_000.01727 units.
    expect(quoteProverTip({ ...base, gasPriceWei: 1n, usdPerEth: base.usdPerEth + 1n })).toBe(3_454_000_001n);
  });
});
