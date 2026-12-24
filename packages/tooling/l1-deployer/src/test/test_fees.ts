import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { encodeFunctionResult } from 'viem';

import {
  type FeesBody,
  type FeesFunder,
  appendFunders,
  feeJarOwner,
  feesInputs,
  feesUnit,
  parseFeesSeed,
  publishFees,
  readFees,
  readFeesSeed,
  requireFunderTerms,
} from '../fees/fees.js';
import { environmentsDirectory } from '../lib/commands.js';
import { sharedSeeds } from '../lib/environment.js';
import { readArtifact } from '../lib/l1_artifact.js';
import type { CatalogRef } from '../lib/s3_catalog_store.js';
import { type Candidate, publishRevision, readCurrent, unitDirectory } from '../lib/unit_record.js';
import type { UnitResult } from '../lib/unit_result.js';
import { requirePermanentContracts } from '../names/common.js';
import {
  addBridge,
  dependsOn,
  fakeAws,
  feesCandidate,
  feesCandidateWithoutRelay,
  feesContract,
  feesFunders,
  feesSeed as seed,
  hex,
  l2,
  memoryStore,
  proof,
  relaySeed,
} from './fixtures.js';

type Json = Record<string, unknown>;

test('a fees seed gives each funder spender terms that the pool accepts, for a funder that can fund', () => {
  assert.deepEqual(parseFeesSeed(seed), seed);
  for (const terms of ['pool', 'relayPool'] as const) {
    for (const [changed, message] of [
      [
        { minFundableBalance: '100000000000000000000', amountPerPeriod: '99999999999999999999' },
        /amountPerPeriod must be at least minFundableBalance/,
      ],
      [{ minFundableBalance: '0', amountPerPeriod: '86400' }, /minFundableBalance must be nonzero/],
      [{ period: '0' }, /period must be nonzero/],
      [{ idleTimeout: '0' }, /idleTimeout must be nonzero/],
      [
        { minFundableBalance: '1', amountPerPeriod: '86399' },
        /amountPerPeriod must refill at least one wei per second/,
      ],
      [{ activeUntil: (2n ** 64n - 1n).toString() }, /activeUntil must be below the uint64 maximum/],
      [{ amountPerPeriod: (2n ** 192n).toString() }, /amountPerPeriod must fit a uint192/],
      [{ activeUntil: (2n ** 64n).toString() }, /activeUntil must fit a uint64/],
      [{ reserve: (2n ** 192n).toString() }, /reserve must fit a uint192/],
      [{ period: 86400 }, /period/],
      [{ extra: '1' }, /must contain only minFundableBalance, /],
    ] as [Json, RegExp][]) {
      assert.throws(() => parseFeesSeed({ ...seed, [terms]: { ...seed[terms], ...changed } }), message, terms);
    }
    // A person chooses each term, so a seed can lack some. The terms that it has keep the rules.
    const capped = { ...seed, [terms]: { amountPerPeriod: '600000000000000000000', period: '86400' } };
    assert.deepEqual(parseFeesSeed(capped), capped);
    assert.throws(
      () => parseFeesSeed({ ...seed, [terms]: { amountPerPeriod: '86399', period: '86400' } }),
      /amountPerPeriod must refill at least one wei per second/,
    );
  }
  assert.throws(
    () => parseFeesSeed({ ...seed, relayPool: { ...seed.relayPool, period: '0' } }),
    /fees relayPool period must be nonzero/,
  );
  // A seed without relayPool parses, so the seed of fees with no relay funder stays readable.
  const { relayPool: _relayPool, ...unfunded } = seed;
  assert.deepEqual(parseFeesSeed(unfunded), unfunded);
  assert.throws(
    () => parseFeesSeed({ ...seed, converter: { ...seed.converter, targetUsd: '0' } }),
    /targetUsd must be nonzero/,
  );
  assert.throws(() => parseFeesSeed({ ...seed, claimFpc: { ...seed.claimFpc, salt: '0x1' } }), /claimFpc\.salt/);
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

// A fees record that lists no funders, as a catalog can hold one: it names one FPC funder and no relay funder. Its
// anchor is the value that such a record carries for these fields.
function recordWithoutFunders(): Json {
  const { funders: _funders, ...body } = feesCandidateWithoutRelay();
  return {
    kind: 'fees',
    id: 'fee-v1',
    environment: 'v6-staging',
    anchorSha256: 'f8120ef453e9e16e0cba71e1654b99cb2c38faf05ba5bed219b07480ce6c386f',
    previous: null,
    ...body,
  };
}

test('a revision of fees can fund another ClaimFPC on other terms, and keeps their owner, jar and converter', () => {
  const store = memoryStore();
  const directory = unitDirectory('fees', 'fee-v1');
  store.setCurrent(directory, store.add(directory, recordWithoutFunders()));
  const current = readCurrent(store, feesUnit, 'fee-v1')!;
  const [listed] = feesFunders();
  assert.deepEqual(current.record.funders, [listed]);
  // The ClaimFPC of the revision has another address, so its funders are other contracts, with terms of their own.
  const fpcBeneficiary = hex('e', 64);
  const pool = { ...seed.pool, minFundableBalance: '600000000000000000000', amountPerPeriod: '600000000000000000000' };
  const fpcFunder: FeesFunder = { contract: 'fpcFunderFeePool', address: hex('f', 40), fpcBeneficiary, terms: pool };
  const [, relayFunder] = feesFunders(fpcBeneficiary);
  const publish = (overrides: Json = {}) =>
    publishRevision(
      store,
      feesUnit,
      'fee-v1',
      feesCandidate({
        fpcBeneficiary,
        seed: { ...seed, pool },
        contracts: { ...(feesCandidate().contracts as Json), fpcFunderFeePool: feesContract('f') },
        funders: appendFunders(current.record.funders, [fpcFunder, relayFunder]),
        ...overrides,
      }) as Candidate<FeesBody>,
    );
  const next = publish();
  assert.equal(next.published, true);
  assert.equal(next.record.anchorSha256, current.record.anchorSha256);
  assert.deepEqual(next.record.funders, [listed, fpcFunder, relayFunder]);
  // The owner, the jar, the fee asset and the converter stay those of the ID.
  for (const [name, fixed] of [
    ['owner', { owner: hex('5', 40) }],
    ['jar', { jar: hex('a', 40) }],
    ['feeAsset', { seed: { ...seed, pool, feeAsset: { ...seed.feeAsset, address: hex('9', 40) } } }],
    ['converter', { seed: { ...seed, pool, converter: { ...seed.converter, targetUsd: '1' } } }],
  ] as [string, Json][]) {
    assert.throws(() => publish(fixed), new RegExp(`${name} is fixed for fee-v1; a new value needs a new fees ID`));
  }
});

test('the list of funders only grows, and a funder on it keeps its terms', () => {
  const [fpcFunder, relayFunder] = feesFunders();
  assert.deepEqual(appendFunders([fpcFunder, relayFunder], [fpcFunder, relayFunder]), [fpcFunder, relayFunder]);
  // Another minimum deploys another funder, which joins the list.
  const cheaper = { ...fpcFunder, address: hex('f', 40), terms: { ...fpcFunder.terms, minFundableBalance: '7' } };
  assert.deepEqual(appendFunders([fpcFunder, relayFunder], [cheaper, relayFunder]), [fpcFunder, relayFunder, cheaper]);
  for (const name of ['amountPerPeriod', 'period', 'idleTimeout', 'activeUntil', 'reserve']) {
    assert.throws(
      () => appendFunders([fpcFunder], [{ ...fpcFunder, terms: { ...fpcFunder.terms, [name]: '86401' } }]),
      /the FeePool listed fpcFunderFeePool 0x7{40} with other terms, and a listed spender keeps its terms/,
      name,
    );
  }
  // A record lists each funder of its contracts once, after the FPC funder that its ID began with.
  const store = memoryStore();
  for (const [funders, message] of [
    [[relayFunder, fpcFunder], /fees fee-v1 must list an FPC funder first/],
    [[fpcFunder], /the funders of fees fee-v1 lack a funder/],
    [[fpcFunder, { ...relayFunder, relayVault: hex('b', 40) }], /the funders of fees fee-v1 lack a funder/],
    [[fpcFunder, relayFunder, fpcFunder], /fees fee-v1 list a funder twice/],
    [[fpcFunder, { ...relayFunder, terms: { period: '86400' } }], /fees funder 1 lacks terms.minFundableBalance, /],
    [[{ ...fpcFunder, relayVault: hex('b', 40) }, relayFunder], /fees funder 0 must contain exactly contract, /],
  ] as [unknown[], RegExp][]) {
    assert.throws(() => store.addRecord(feesUnit, 'fee-v1', feesCandidate({ funders })), message);
  }
});

// What the FeePool's `spenders()` returns while it lists `funders`.
function spendersOf(funders: FeesFunder[]): string {
  return encodeFunctionResult({
    abi: readArtifact('FeePool.sol/FeePool.json').abi,
    functionName: 'spenders',
    result: funders.map(({ address, terms }) => ({
      config: {
        spender: address,
        idleTimeout: BigInt(terms.idleTimeout),
        reserve: BigInt(terms.reserve),
        activeUntil: BigInt(terms.activeUntil),
        amountPerPeriod: BigInt(terms.amountPerPeriod),
        period: BigInt(terms.period),
      },
      rateCapLeft: 0n,
      lastPulledAt: 0n,
      protectedReserves: 0n,
    })),
  });
}

// Writes a stand-in for cast in `directory`. It answers a command from `responses`, by its words before --rpc-url or by
// the first three of them, and fails for any other command.
function castAnswers(directory: string, responses: Record<string, string>): void {
  writeFileSync(
    path.join(directory, 'cast'),
    `#!/usr/bin/env node
const responses = ${JSON.stringify(responses)};
const args = process.argv.slice(2);
const words = args.slice(0, args.indexOf('--rpc-url'));
const key = [words.join(' '), words.slice(0, 3).join(' ')].find(key => key in responses);
if (key === undefined) process.exit(2);
console.log(responses[key]);
`,
    { mode: 0o755 },
  );
}

test('a run stops when the FeePool lists one of its funders with other terms than the seed has', t => {
  const [fpcFunder, relayFunder] = feesFunders();
  const feePool = hex('6', 40);
  const directory = mkdtempSync(path.join(os.tmpdir(), 'zkmoney-fees-cast-'));
  const previousPath = process.env.PATH;
  t.after(() => {
    process.env.PATH = previousPath;
    rmSync(directory, { recursive: true, force: true });
  });
  process.env.PATH = `${directory}${path.delimiter}${previousPath ?? ''}`;
  // The FeePool is deployed when `spenders` is a list, and it lists them.
  const pool = (spenders: FeesFunder[] | null) =>
    castAnswers(directory, {
      [`code ${feePool}`]: spenders ? '0x01' : '0x',
      [`call ${feePool} spenders()`]: spendersOf(spenders ?? []),
    });
  const check = (listed: FeesFunder[] = []) =>
    requireFunderTerms(
      { seed, relay: relaySeed, fpcBeneficiary: fpcFunder.fpcBeneficiary, listed },
      { feePool, fpcFunderFeePool: fpcFunder.address, relayFunderFeePool: relayFunder.address },
      'http://127.0.0.1:1',
    );
  // The root appends the funders that the pool lacks, and leaves those that it lists with the terms of the seed.
  for (const spenders of [null, [], [fpcFunder], [fpcFunder, relayFunder]]) {
    pool(spenders);
    check();
    check([fpcFunder, relayFunder]);
  }
  const reserved = { ...relayFunder, terms: { ...relayFunder.terms, reserve: '1' } };
  pool([fpcFunder, reserved]);
  assert.throws(check, /the FeePool lists relayFunderFeePool 0xe{40} with \{.*"reserve":"1"\}, not the seed's terms/);
  // The fees' record keeps a funder's terms after the pool released it.
  pool([]);
  assert.throws(() => check([fpcFunder, reserved]), /the FeePool listed relayFunderFeePool 0xe{40} with other terms/);
});

test('a run on fees that list one funder funds another ClaimFPC and its relay balance from the same pool', async t => {
  const work = mkdtempSync(path.join(os.tmpdir(), 'zkmoney-fees-run-'));
  const before = { ...process.env };
  t.after(() => {
    process.env = before;
    rmSync(work, { recursive: true, force: true });
  });
  const catalog = fakeAws(work);
  const environments = path.join(work, 'environments');
  const rpc = 'http://127.0.0.1:1';
  Object.assign(process.env, catalog.env, { ZKMONEY_ENVIRONMENTS_DIR: environments, ETH_RPC_URL: rpc });
  // The fees fund one ClaimFPC with one funder. The run derives another ClaimFPC and names a relay deployment.
  const directory = unitDirectory('fees', 'fee-v1');
  const current = catalog.add(directory, recordWithoutFunders());
  catalog.setCurrent(directory, current);
  const writeSeed = (kind: string, value: unknown) => {
    mkdirSync(path.join(environments, 'deployments/seeds/v6-staging', kind), { recursive: true });
    writeFileSync(path.join(environments, 'deployments/seeds/v6-staging', kind, 'fee.json'), JSON.stringify(value));
  };
  writeSeed('relays', relaySeed);
  const { vault, executor, oxideWithdrawer } = relaySeed;
  const at = (digit: string) => hex(digit, 40);
  const [owner, setter, feePool, jar, releaser] = [at('4'), at('5'), at('6'), at('8'), at('9')];
  const [listed] = feesFunders();
  // The jar of the fees and their FeePool are on the chain.
  const deployedFees = {
    [`call ${l2.rollup} getFeeAsset()(address)`]: seed.feeAsset.address,
    [`call ${seed.converter.factoryAddress} predictJar(address,bytes32)(address)`]: jar,
    [`code ${jar}`]: '0x01',
    [`call ${jar} owner()(address)`]: feeJarOwner,
    [`call ${jar} releaser()(address)`]: releaser,
    [`call ${releaser} configSetter()(address)`]: setter,
    [`call ${setter} RECIPIENT()(address)`]: feePool,
    [`code ${feePool}`]: '0x01',
  };
  const bin = path.join(work, 'bin');
  castAnswers(bin, { ...deployedFees, [`call ${feePool} spenders()`]: spendersOf([listed]) });
  const common = {
    chainId: 1,
    registryAddress: hex('1', 40),
    registryCodeHash: hex('1', 64),
    ...l2,
    portalOwner: owner,
  };
  const fpcBeneficiary = hex('b', 64);
  assert.notEqual(fpcBeneficiary, listed.fpcBeneficiary);
  const prepare = () =>
    feesInputs(
      'v6-staging',
      'fee-v1',
      common,
      catalog,
      async claimFpc => {
        assert.deepEqual(claimFpc, seed.claimFpc);
        return { address: fpcBeneficiary, configHash: hex('c', 64) };
      },
      { thresholdSetter: setter, feePool },
    );
  // The converter stays that of the ID. The ClaimFPC does not.
  writeSeed('fees', { ...seed, converter: { ...seed.converter, targetUsd: '1' } });
  await assert.rejects(prepare, /converter is fixed for fee-v1; a new value needs a new fees ID/);
  writeSeed('fees', seed);
  const prepared = await prepare();
  assert.deepEqual(prepared.listed, [listed]);
  assert.deepEqual(prepared.evidence.previous, current);
  assert.equal(prepared.fpcBeneficiary, fpcBeneficiary);
  assert.equal(prepared.variables.fundedFpcBeneficiary, fpcBeneficiary);
  const fpcFunder: FeesFunder = { ...listed, address: at('f'), fpcBeneficiary };
  const [, relayFunder] = feesFunders(fpcBeneficiary);
  requireFunderTerms(
    prepared,
    { feePool, fpcFunderFeePool: fpcFunder.address, relayFunderFeePool: relayFunder.address },
    rpc,
  );
  // The root deployed the two funders and the owner appended them.
  const deployed = (digit: string) => ({ address: at(digit), creationProof: { address: at(digit), ...proof(digit) } });
  const publish = (previous: CatalogRef) =>
    publishFees({
      bucket: 'oxide-releases-test',
      environment: 'v6-staging',
      sourceCommit: 'a'.repeat(40),
      evidence: { ...prepared.evidence, previous },
      rollup: l2.rollup,
      unit: {
        contract: {
          feeJarThresholdSetter: deployed('5'),
          feePool: deployed('6'),
          fpcFunderFeePool: deployed('f'),
          relayFunderFeePool: deployed('e'),
        },
        external: { relayVault: vault, relayExecutor: executor, oxideWithdrawer },
      } as unknown as UnitResult,
    });
  const chain = {
    ...deployedFees,
    'block 1 --field hash': proof('5').blockHash,
    ...Object.fromEntries(['5', '6', 'f', 'e'].map(digit => [`codehash ${at(digit)}`, hex(digit, 64)])),
    [`call ${feePool} spenders()`]: spendersOf([listed, fpcFunder, relayFunder]),
    [`call ${fpcFunder.address} L2_BENEFICIARY()(bytes32)`]: fpcBeneficiary,
    [`call ${relayFunder.address} APP()(bytes32)`]: fpcBeneficiary,
    [`call ${relayFunder.address} RELAY_VAULT()(address)`]: vault.address,
    ...Object.fromEntries([vault, executor, oxideWithdrawer].map(item => [`codehash ${item.address}`, item.codeHash])),
    [`call ${vault.address} EXECUTOR()(address)`]: executor.address,
    [`call ${vault.address} LEDGER()(bytes32)`]: relaySeed.ledger,
    'block-number': '7',
  };
  // A chain that differs from the run publishes nothing.
  for (const [changed, message] of [
    [{ [`call ${feePool} spenders()`]: spendersOf([listed, fpcFunder]) }, /does not list relayFunderFeePool 0xe{40}/],
    [
      { [`call ${feePool} spenders()`]: spendersOf([{ ...fpcFunder, terms: relayFunder.terms }, relayFunder]) },
      /the FeePool lists fpcFunderFeePool 0xf{40} with .*, not the seed's terms/,
    ],
    [
      { [`call ${fpcFunder.address} L2_BENEFICIARY()(bytes32)`]: listed.fpcBeneficiary },
      /FPC funder beneficiary differs/,
    ],
    [{ [`call ${relayFunder.address} APP()(bytes32)`]: listed.fpcBeneficiary }, /relay funder app differs/],
    [{ [`call ${relayFunder.address} RELAY_VAULT()(address)`]: executor.address }, /relay funder vault differs/],
    [{ [`codehash ${oxideWithdrawer.address}`]: vault.codeHash }, /oxideWithdrawer code hash differs/],
  ] as [Record<string, string>, RegExp][]) {
    castAnswers(bin, { ...chain, ...changed });
    assert.throws(() => publish(current), message);
  }
  castAnswers(bin, chain);
  const published = publish(current);
  const record = readFees(catalog, published);
  assert.deepEqual(record.previous, current);
  assert.deepEqual(record.funders, [listed, fpcFunder, relayFunder]);
  assert.equal(record.fpcBeneficiary, fpcBeneficiary);
  assert.deepEqual(record.relay, relaySeed);
  assert.deepEqual(record.observed, { block: '7' });
  // The same run again publishes nothing, and reads no chain for it.
  castAnswers(bin, {});
  assert.deepEqual(publish(published), published);
});

test('fees require no other unit, and a relay funder comes with its relay deployment', () => {
  const store = memoryStore();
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
  const { relayPool: _relayPool, ...unfunded } = seed;
  for (const partial of [{ relay: undefined }, { relaySeedSha256: undefined }, { seed: unfunded }]) {
    assert.throws(
      () => store.addRecord(feesUnit, 'fee-v2', feesCandidate(partial)),
      /fees fee-v2 must have the terms of a relay funder, a relay deployment and its seed's SHA-256, or none/,
    );
  }
});

test('a fees plan deploys the FeePool and the setter once and never moves them, and may redeploy a funder', () => {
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
  for (const funder of ['contract:fpcFunderFeePool', 'contract:relayFunderFeePool'])
    requirePermanentContracts('fees', [planned(funder, hex('1', 40))]);
  for (const id of ['contract:feePool', 'contract:feeJarThresholdSetter'])
    assert.throws(
      () => requirePermanentContracts('fees', [planned(id, hex('1', 40))]),
      new RegExp(`${id} would move from 0x1{40} to 0x2{40}; .* needs a new fees ID`),
    );
});
