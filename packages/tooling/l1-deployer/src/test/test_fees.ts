import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { type FeesBody, feesUnit, parseFeesSeed, readFeesSeed } from '../fees/fees.js';
import { environmentsDirectory } from '../lib/commands.js';
import { sharedSeeds } from '../lib/environment.js';
import { readCurrent, requireAnchor } from '../lib/unit_record.js';
import { requirePermanentContracts } from '../names/common.js';
import { addBridge, dependsOn, feesCandidate, feesContract, feesSeed as seed, hex, memoryStore } from './fixtures.js';

type Json = Record<string, unknown>;

test('a fees seed gives spender terms that the pool accepts, for a funder that can fund', () => {
  assert.deepEqual(parseFeesSeed(seed), seed);
  for (const [changed, message] of [
    [{ amountPerPeriod: '99999999999999999999' }, /amountPerPeriod must be at least minFundableBalance/],
    [{ minFundableBalance: '0', amountPerPeriod: '86400' }, /minFundableBalance must be nonzero/],
    [{ period: '0' }, /period must be nonzero/],
    [{ idleTimeout: '0' }, /idleTimeout must be nonzero/],
    [{ minFundableBalance: '1', amountPerPeriod: '86399' }, /amountPerPeriod must refill at least one wei per second/],
    [{ activeUntil: (2n ** 64n - 1n).toString() }, /activeUntil must be below the uint64 maximum/],
    [{ amountPerPeriod: (2n ** 192n).toString() }, /amountPerPeriod must fit a uint192/],
    [{ activeUntil: (2n ** 64n).toString() }, /activeUntil must fit a uint64/],
    [{ reserve: (2n ** 192n).toString() }, /reserve must fit a uint192/],
    [{ period: 86400 }, /period/],
  ] as [Json, RegExp][]) {
    assert.throws(() => parseFeesSeed({ ...seed, pool: { ...seed.pool, ...changed } }), message);
  }
  assert.throws(() => parseFeesSeed({ ...seed, pool: { ...seed.pool, extra: '1' } }), /exactly/);
  assert.throws(
    () => parseFeesSeed({ ...seed, converter: { ...seed.converter, targetUsd: '0' } }),
    /targetUsd must be nonzero/,
  );
  assert.throws(() => parseFeesSeed({ ...seed, claimFpc: { ...seed.claimFpc, salt: '0x1' } }), /claimFpc salt/);
  assert.throws(() => parseFeesSeed({ ...seed, claimFpc: { ...seed.claimFpc, beneficiary: hex('d', 64) } }), /exactly/);
  assert.throws(() => parseFeesSeed({ ...seed, fundedBridge: 'tst' }), /exactly/);
});

test('every checked-in fees seed parses', () => {
  const seeds = path.join(environmentsDirectory(), 'deployments/seeds');
  let count = 0;
  for (const environment of readdirSync(seeds)) {
    const directory = path.join(seeds, environment, 'fees');
    let files: string[] = [];
    try {
      files = readdirSync(directory);
    } catch {
      continue;
    }
    for (const file of files) {
      const name = file.replace(/\.json$/, '');
      const id = sharedSeeds(environment) ? `${name}-nightly` : name;
      readFeesSeed(environment, id);
      count++;
    }
  }
  assert.ok(count > 0);
});

test('fees keep their jar, funded FPC, converter and spender terms; a revision can change the minimum', () => {
  const store = memoryStore();
  store.addRecord(feesUnit, 'fee-v1', feesCandidate());
  const current = readCurrent(store, feesUnit, 'fee-v1')!;
  assert.equal(current.record.jar, hex('8', 40));
  const anchor = (overrides: Json) =>
    requireAnchor(feesUnit, current, feesCandidate(overrides) as unknown as FeesBody, {});
  anchor({ seed: { ...seed, pool: { ...seed.pool, minFundableBalance: '7' } }, contracts: {} });
  for (const name of ['amountPerPeriod', 'period', 'idleTimeout', 'activeUntil', 'reserve'])
    assert.throws(() => anchor({ seed: { ...seed, pool: { ...seed.pool, [name]: '1' } } }), /fixed/);
  assert.throws(() => anchor({ jar: hex('a', 40) }), /fixed/);
  assert.throws(() => anchor({ seed: { ...seed, converter: { ...seed.converter, targetUsd: '1' } } }), /fixed/);
  assert.throws(() => anchor({ fpcBeneficiary: hex('e', 64) }), /fixed/);
  // Fees require no other unit.
  const bridge = addBridge(store, 'brg-tst-v1');
  assert.throws(
    () =>
      store.addRecord(
        feesUnit,
        'fee-v2',
        feesCandidate({ requires: { bridge: dependsOn(store, 'identity', bridge.ref) } }),
      ),
    /fees require no other unit/,
  );
  assert.throws(
    () => store.addRecord(feesUnit, 'fee-v2', feesCandidate({ contracts: { feePool: feesContract('6') } })),
    /fees contracts must be/,
  );
});

test('a fees plan deploys the FeePool and the setter once and never moves them, and may redeploy the funder', () => {
  const planned = (id: string, previousAddress: string | null) => ({
    id,
    action: 'deploy',
    address: hex('2', 40),
    observation: { stateComparison: { previousAddress } },
  });
  requirePermanentContracts('fees', [
    planned('contract:feePool', null),
    planned('contract:feeJarThresholdSetter', null),
  ]);
  requirePermanentContracts('fees', [planned('contract:fpcFunderFeePool', hex('1', 40))]);
  for (const id of ['contract:feePool', 'contract:feeJarThresholdSetter'])
    assert.throws(
      () => requirePermanentContracts('fees', [planned(id, hex('1', 40))]),
      new RegExp(`${id} would move from 0x1{40} to 0x2{40}; .* needs a new fees ID`),
    );
});
