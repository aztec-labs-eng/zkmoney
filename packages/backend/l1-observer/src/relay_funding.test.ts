import { describe, expect, it } from 'vitest';
import type { PublicClient } from 'viem';

import { readClaimFpcBalances, readL1Funding } from './relay_funding.js';
import {
  APP,
  AZTEC,
  FEE_ASSET,
  FEE_SPLITTER,
  FakeRelayL1,
  FakeRelayNode,
  LEDGER,
  OTHER_APP,
  VAULT,
} from './test_fixtures.js';

describe('readClaimFpcBalances', () => {
  it('reads what the relay ledger and the fee juice contract hold for the ClaimFPC', async () => {
    const node = new FakeRelayNode();
    await node.setBalances(APP, { relay: 2_800n * AZTEC, feeJuice: 1_200n * AZTEC + AZTEC / 2n });
    await node.setBalances(OTHER_APP, { relay: 7n * AZTEC, feeJuice: 9n * AZTEC });

    expect(await readClaimFpcBalances(node.asNode(), { app: APP, ledger: LEDGER })).toEqual({
      relay: 2_800,
      feeJuice: 1_200.5,
    });
  });
});

describe('readL1Funding', () => {
  it('reads the remainder of the ClaimFPC in the vault and what the FeeSplitter holds', async () => {
    const l1 = new FakeRelayL1();
    l1.remainders.set(APP, 40n * AZTEC);
    l1.remainders.set(OTHER_APP, 99n * AZTEC);
    l1.feeSplitterBalance = 300n * AZTEC;

    const funding = await readL1Funding({
      client: l1.asClient<PublicClient>(),
      app: APP,
      vault: VAULT,
      feeSplitter: FEE_SPLITTER,
      feeAsset: FEE_ASSET,
      blockNumber: l1.latest.number,
    });

    expect(funding).toEqual({ vaultRemainder: 40, feeSplitterBalance: 300 });
  });
});
