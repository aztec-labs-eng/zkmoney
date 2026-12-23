import { describe, expect, it } from 'vitest';
import type { PublicClient } from 'viem';

import { readClaimFpcBalances, readL1Funding } from './relay_funding.js';
import {
  APP,
  AZTEC,
  FEE_POOL,
  FPC_FUNDER_FEE_POOL,
  FakeRelayL1,
  FakeRelayNode,
  type FakeSpender,
  LEDGER,
  OTHER_APP,
  RELAY_FUNDER,
  VAULT,
  spender,
} from './test_fixtures.js';

const NOW = 1_000_000;
const DAY = 86_400n;

function funding(l1: FakeRelayL1) {
  return readL1Funding({
    client: l1.asClient<PublicClient>(),
    app: APP,
    vault: VAULT,
    feePool: FEE_POOL,
    funders: { fee_juice: FPC_FUNDER_FEE_POOL, relay: RELAY_FUNDER },
    blockNumber: l1.latest.number,
    nowSeconds: NOW,
  });
}

/** A FeePool that lists `spenders` and lets each funder pull `available`. */
function poolOf(spenders: FakeSpender[], available: { feeJuice: bigint; relay: bigint }): FakeRelayL1 {
  const l1 = new FakeRelayL1();
  l1.feePool.spenders = spenders;
  l1.feePool.available.set(FPC_FUNDER_FEE_POOL, available.feeJuice);
  l1.feePool.available.set(RELAY_FUNDER, available.relay);
  return l1;
}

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
  it('reads the remainder of the ClaimFPC in the vault, the balance of the FeePool and the allowance of each funder', async () => {
    const end = BigInt(NOW) + 30n * DAY;
    const l1 = poolOf(
      [
        spender(FPC_FUNDER_FEE_POOL, { activeUntil: end, lastPulledAt: BigInt(NOW) - DAY }),
        spender(RELAY_FUNDER, { activeUntil: end + DAY, lastPulledAt: BigInt(NOW) - DAY }),
      ],
      { feeJuice: 600n * AZTEC, relay: 150n * AZTEC },
    );
    l1.remainders.set(APP, 40n * AZTEC);
    l1.remainders.set(OTHER_APP, 99n * AZTEC);
    l1.feePool.balance = 130_000n * AZTEC;

    expect(await funding(l1)).toEqual({
      vaultRemainder: 40,
      feePoolBalance: 130_000,
      funders: [
        { funder: 'fee_juice', available: 600, timeLeftSeconds: 30 * 86_400 },
        { funder: 'relay', available: 150, timeLeftSeconds: 31 * 86_400 },
      ],
    });
  });

  it.each([
    ['past its end', { activeUntil: BigInt(NOW) - 1n, lastPulledAt: BigInt(NOW) - DAY }, 0],
    [
      'that goes idle before its end',
      { activeUntil: BigInt(NOW) + 30n * DAY, lastPulledAt: BigInt(NOW) - 5n * DAY, idleTimeout: 7n * DAY },
      2 * 86_400,
    ],
    [
      'that is idle',
      { activeUntil: BigInt(NOW) + 30n * DAY, lastPulledAt: BigInt(NOW) - 8n * DAY, idleTimeout: 7n * DAY },
      0,
    ],
  ])('reports the time left of a funder %s', async (_name, terms, timeLeftSeconds) => {
    const l1 = poolOf(
      [
        spender(FPC_FUNDER_FEE_POOL, { activeUntil: BigInt(NOW) + DAY, lastPulledAt: BigInt(NOW) }),
        spender(RELAY_FUNDER, terms),
      ],
      { feeJuice: 600n * AZTEC, relay: 0n },
    );

    const { funders } = await funding(l1);

    expect(funders).toEqual([
      { funder: 'fee_juice', available: 600, timeLeftSeconds: 86_400 },
      { funder: 'relay', available: 0, timeLeftSeconds },
    ]);
  });

  it('reports no allowance and no time left for a funder that the FeePool does not list', async () => {
    const l1 = poolOf([spender(RELAY_FUNDER, { activeUntil: BigInt(NOW) + DAY, lastPulledAt: BigInt(NOW) })], {
      feeJuice: 0n,
      relay: 600n * AZTEC,
    });

    const { funders } = await funding(l1);

    expect(funders).toEqual([
      { funder: 'fee_juice', available: 0, timeLeftSeconds: 0 },
      { funder: 'relay', available: 600, timeLeftSeconds: 86_400 },
    ]);
  });
});
