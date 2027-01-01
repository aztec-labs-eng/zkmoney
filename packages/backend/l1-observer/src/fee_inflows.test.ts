import { describe, expect, it } from 'vitest';
import { type Address, type PublicClient, maxUint256 } from 'viem';

import { type FeeSource, type SinkState, updateFeeInflows } from './fee_inflows.js';
import { AZTEC, FEE_ASSET, FEE_JAR, FEE_SPLITTER, FakeRelayL1, OPEN, THRESHOLD_SETTER } from './test_fixtures.js';
import { TOKEN } from './test_helpers.js';

const USDC = '0x0000000000000000000000000000000000000501' as Address;
const OTHER_JAR = '0x0000000000000000000000000000000000000502' as Address;
const ELSEWHERE = '0x0000000000000000000000000000000000000503' as Address;
const DAI = 10n ** 18n;

const SOURCE: FeeSource = {
  label: 'v1',
  jar: FEE_JAR,
  jarTokens: [TOKEN],
  feeSplitter: FEE_SPLITTER,
  feeAsset: FEE_ASSET,
  thresholdSetter: THRESHOLD_SETTER,
};

interface Fixture {
  l1: FakeRelayL1;
  state: Record<string, SinkState>;
}

function fixture(): Fixture {
  const l1 = new FakeRelayL1();
  l1.tokens.set(USDC, { symbol: 'USDC', decimals: 6 });
  return { l1, state: {} };
}

function run(test: Fixture, sources: FeeSource[] = [SOURCE]) {
  return updateFeeInflows({
    client: test.l1.asClient<PublicClient>(),
    sources,
    state: test.state,
    finalized: test.l1.finalized.number,
    latest: test.l1.latest.number,
    deadline: OPEN,
  });
}

function transfer(token: Address, to: Address, value: bigint, blockNumber: bigint) {
  return { token, to, value, blockNumber };
}

describe('updateFeeInflows', () => {
  it('counts the finalized transfers into the jar and the FeeSplitter from its first run on', async () => {
    const test = fixture();
    test.l1.transfers.push(
      transfer(TOKEN, FEE_JAR, 5n * DAI, 100n),
      transfer(FEE_ASSET, FEE_SPLITTER, 7n * AZTEC, 100n),
    );
    expect((await run(test)).value.get('v1')).toEqual({
      jar: [{ symbol: 'DAI', amount: 0 }],
      feeSplitter: 0,
      feeAssetPerUsd: 130,
    });

    test.l1.transfers.push(
      transfer(TOKEN, FEE_JAR, 30n * DAI, 101n),
      transfer(TOKEN, FEE_JAR, DAI / 2n, 104n),
      transfer(USDC, FEE_JAR, 9_000_000n, 102n),
      transfer(TOKEN, ELSEWHERE, 11n * DAI, 102n),
      transfer(FEE_ASSET, FEE_SPLITTER, 12n * AZTEC, 103n),
      transfer(FEE_ASSET, FEE_JAR, 3n * AZTEC, 103n),
      transfer(TOKEN, FEE_JAR, 100n * DAI, 106n),
    );
    test.l1.finalized.number = 105n;

    const counted = { jar: [{ symbol: 'DAI', amount: 30.5 }], feeSplitter: 12, feeAssetPerUsd: 130 };
    expect(await run(test)).toEqual({ value: new Map([['v1', counted]]), failures: [] });
    expect((await run(test)).value.get('v1')).toEqual(counted);
  });

  it('continues above its cursor from a state that was stored as JSON, in ranges of 2,000 blocks', async () => {
    const test = fixture();
    await run(test);
    test.state = JSON.parse(JSON.stringify(test.state)) as Record<string, SinkState>;
    test.l1.transfers.push(transfer(TOKEN, FEE_JAR, 2n * DAI, 150n), transfer(TOKEN, FEE_JAR, 3n * DAI, 2_400n));
    test.l1.finalized.number = 2_500n;

    expect((await run(test)).value.get('v1')?.jar).toEqual([{ symbol: 'DAI', amount: 5 }]);
    expect(test.l1.logQueries.filter(query => query.address.includes(TOKEN))).toEqual([
      { address: [TOKEN], fromBlock: 101n, toBlock: 2_100n },
      { address: [TOKEN], fromBlock: 2_101n, toBlock: 2_500n },
    ]);
  });

  it('counts each token of a jar that two labels share, for the labels that name it', async () => {
    const test = fixture();
    const sources = [SOURCE, { ...SOURCE, label: 'v2', jarTokens: [TOKEN, USDC] }];
    await run(test, sources);
    test.l1.transfers.push(
      transfer(TOKEN, FEE_JAR, 4n * DAI, 101n),
      transfer(USDC, FEE_JAR, 2_500_000n, 101n),
      transfer(FEE_ASSET, FEE_SPLITTER, 6n * AZTEC, 101n),
    );
    test.l1.finalized.number = 105n;

    const { value, failures } = await run(test, sources);

    expect(failures).toEqual([]);
    expect(value.get('v1')).toMatchObject({ jar: [{ symbol: 'DAI', amount: 4 }], feeSplitter: 6 });
    expect(value.get('v2')).toMatchObject({
      jar: [
        { symbol: 'DAI', amount: 4 },
        { symbol: 'USDC', amount: 2.5 },
      ],
      feeSplitter: 6,
    });
  });

  it('reports no price while the threshold setter quotes no conversion', async () => {
    const test = fixture();
    test.l1.quote = maxUint256;

    const { value, failures } = await run(test);

    expect(failures).toEqual([]);
    expect(value.get('v1')).toEqual({ jar: [{ symbol: 'DAI', amount: 0 }], feeSplitter: 0, feeAssetPerUsd: undefined });
  });

  it('fails the label whose jar cannot be scanned, and reports the other label', async () => {
    const test = fixture();
    const sources = [SOURCE, { ...SOURCE, label: 'v2', jar: OTHER_JAR }];
    await run(test, sources);
    test.l1.transfers.push(transfer(TOKEN, FEE_JAR, 4n * DAI, 101n), transfer(TOKEN, OTHER_JAR, 8n * DAI, 101n));
    test.l1.finalized.number = 105n;
    test.l1.failing.add(`getLogs:${OTHER_JAR}`);

    const { value, failures } = await run(test, sources);

    expect(failures).toEqual([{ label: 'v2', error: new Error(`getLogs:${OTHER_JAR} failed`) }]);
    expect([...value.keys()]).toEqual(['v1']);
    expect(value.get('v1')?.jar).toEqual([{ symbol: 'DAI', amount: 4 }]);

    test.l1.failing.clear();
    expect((await run(test, sources)).value.get('v2')?.jar).toEqual([{ symbol: 'DAI', amount: 8 }]);
  });

  it('stops at the scan deadline and counts the rest in the next run', async () => {
    const test = fixture();
    await run(test);
    test.l1.transfers.push(transfer(TOKEN, FEE_JAR, 2n * DAI, 150n), transfer(TOKEN, FEE_JAR, 3n * DAI, 2_400n));
    test.l1.finalized.number = 2_500n;
    let checks = 0;
    const deadline = {
      expired: false,
      get stopScan() {
        checks += 1;
        return checks > 1;
      },
    };

    const stopped = await updateFeeInflows({
      client: test.l1.asClient<PublicClient>(),
      sources: [SOURCE],
      state: test.state,
      finalized: 2_500n,
      latest: 2_510n,
      deadline,
    });

    expect(stopped.value.get('v1')?.jar).toEqual([{ symbol: 'DAI', amount: 2 }]);
    expect((await run(test)).value.get('v1')?.jar).toEqual([{ symbol: 'DAI', amount: 5 }]);
  });
});
