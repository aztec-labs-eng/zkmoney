import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { type Hex, keccak256 } from 'viem';

import { feeJarOwner, feesInputs, feesUnit, parseFeesSeed, publishFees, readFees, readFeesSeed } from '../fees/fees.js';
import { environmentsDirectory } from '../lib/commands.js';
import { sharedSeeds } from '../lib/environment.js';
import type { CatalogRef } from '../lib/s3_catalog_store.js';
import type { UnitResult } from '../lib/unit_result.js';
import {
  addBridge,
  dependsOn,
  fakeAws,
  feesCandidate,
  feesContract,
  feesSeed as seed,
  hex,
  l2,
  memoryStore,
  proof,
  relaySeed,
} from './fixtures.js';

type Json = Record<string, unknown>;

test('a fees seed splits at most the whole of the fees', () => {
  assert.deepEqual(parseFeesSeed(seed), seed);
  for (const [changed, message] of [
    [{ relayBps: '10001' }, /relayBps must be at most 10000/],
    [{ relayBps: 8000 }, /relayBps/],
    [{ relayBps: undefined }, /relayBps/],
    [{ converter: { ...seed.converter, targetUsd: '0' } }, /targetUsd must be nonzero/],
    [{ claimFpc: { ...seed.claimFpc, salt: '0x1' } }, /claimFpc\.salt/],
    [{ claimFpc: { ...seed.claimFpc, beneficiary: hex('d', 64) } }, /exactly/],
    [{ fundedBridge: 'tst' }, /exactly/],
  ] as [Json, RegExp][]) {
    assert.throws(() => parseFeesSeed({ ...seed, ...changed }), message);
  }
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

// Writes a stand-in for cast in `directory`. It answers a command from `responses`, by its words before --rpc-url, the
// first three of them or the first, and fails for any other command. The factory's jar has the address its salt ends in.
function castAnswers(directory: string, responses: Record<string, string>): void {
  writeFileSync(
    path.join(directory, 'cast'),
    `#!/usr/bin/env node
const responses = ${JSON.stringify(responses)};
const args = process.argv.slice(2);
const words = args.slice(0, args.indexOf('--rpc-url'));
const key = [words.join(' '), words.slice(0, 3).join(' '), words[0]].find(key => key in responses);
if (words[2]?.startsWith('predictJar(')) console.log('0x' + words.at(-1).slice(-40));
else if (key === undefined) process.exit(2);
else console.log(responses[key]);
`,
    { mode: 0o755 },
  );
}

test('a run funds the ClaimFPC that it derives, and one with another ClaimFPC names the jar it moved from', async t => {
  const work = mkdtempSync(path.join(os.tmpdir(), 'zkmoney-fees-run-'));
  const before = { ...process.env };
  t.after(() => {
    process.env = before;
    rmSync(work, { recursive: true, force: true });
  });
  const catalog = fakeAws(work);
  const environments = path.join(work, 'environments');
  Object.assign(process.env, catalog.env, {
    ZKMONEY_ENVIRONMENTS_DIR: environments,
    ETH_RPC_URL: 'http://127.0.0.1:1',
  });
  for (const [kind, value] of Object.entries({ fees: seed, relays: relaySeed })) {
    mkdirSync(path.join(environments, 'deployments/seeds/v6-staging', kind), { recursive: true });
    writeFileSync(path.join(environments, 'deployments/seeds/v6-staging', kind, 'fee.json'), JSON.stringify(value));
  }
  const { vault, executor, oxideWithdrawer } = relaySeed;
  const at = (digit: string) => hex(digit, 40);
  const [owner, releaser] = [at('4'), at('9')];
  const { factoryAddress } = seed.converter;
  const bin = path.join(work, 'bin');
  // No jar has code yet, so the simulated factory call gives the releaser.
  castAnswers(bin, {
    [`call ${l2.rollup} getFeeAsset()(address)`]: seed.feeAsset.address,
    code: '0x',
    [`call ${factoryAddress} deploy(address,address,uint256,address,address,bytes32)(address,address)`]: `${at(
      '8',
    )}\n${releaser}`,
  });
  const common = {
    chainId: 1,
    registryAddress: hex('1', 40),
    registryCodeHash: hex('1', 64),
    ...l2,
    portalOwner: owner,
  };
  const prepare = (fpc: string) =>
    feesInputs('v6-staging', 'fee-v1', common, catalog, async claimFpc => {
      assert.deepEqual(claimFpc, seed.claimFpc);
      return { address: fpc, configHash: hex('c', 64) };
    });
  const fpcBeneficiary = hex('b', 64);
  const prepared = await prepare(fpcBeneficiary);
  assert.equal(prepared.variables.fundedFpcBeneficiary, fpcBeneficiary);
  // The jar's salt commits to the setter, which pins the fee splitter of one ClaimFPC.
  const { thresholdSetter, jar } = prepared.evidence;
  assert.equal(prepared.variables.feeJarSalt, keccak256(thresholdSetter as Hex));
  assert.equal(prepared.evidence.releaser, releaser);
  const moved = await prepare(hex('d', 64));
  assert.notEqual(moved.evidence.jar, jar);

  const feeSplitter = at('6');
  const deployed = (to: string, digit: string) => ({ address: to, creationProof: { address: to, ...proof(digit) } });
  const publish = (previous: CatalogRef | null, evidence = prepared.evidence, paid = feeSplitter) =>
    publishFees({
      bucket: 'oxide-releases-test',
      environment: 'v6-staging',
      sourceCommit: 'a'.repeat(40),
      evidence: { ...evidence, previous },
      rollup: l2.rollup,
      unit: {
        contract: {
          feeJarThresholdSetter: deployed(evidence.thresholdSetter, '5'),
          feeSplitter: deployed(paid, '6'),
        },
        external: { relayVault: vault, relayExecutor: executor, oxideWithdrawer },
      } as unknown as UnitResult,
    });
  const chainOf = (run: typeof prepared.evidence, paid: string) => ({
    'block 1 --field hash': proof('5').blockHash,
    [`call ${run.jar} owner()(address)`]: feeJarOwner,
    [`call ${run.jar} releaser()(address)`]: releaser,
    [`codehash ${run.thresholdSetter}`]: hex('5', 64),
    [`codehash ${paid}`]: hex('6', 64),
    [`call ${releaser} configSetter()(address)`]: run.thresholdSetter,
    [`call ${run.thresholdSetter} RECIPIENT()(address)`]: paid,
    [`call ${paid} FPC()(bytes32)`]: run.fpcBeneficiary,
    [`call ${paid} RELAY_VAULT()(address)`]: vault.address,
    ...Object.fromEntries([vault, executor, oxideWithdrawer].map(item => [`codehash ${item.address}`, item.codeHash])),
    [`call ${vault.address} EXECUTOR()(address)`]: executor.address,
    [`call ${vault.address} LEDGER()(bytes32)`]: relaySeed.ledger,
    'block-number': '7',
  });
  const chain = chainOf(prepared.evidence, feeSplitter);
  // A chain that differs from the run publishes nothing.
  for (const [changed, message] of [
    [{ [`call ${feeSplitter} FPC()(bytes32)`]: hex('d', 64) }, /fee splitter FPC differs/],
    [{ [`call ${feeSplitter} RELAY_VAULT()(address)`]: executor.address }, /fee splitter vault differs/],
    [{ [`call ${thresholdSetter} RECIPIENT()(address)`]: owner }, /fee jar recipient differs/],
    [{ [`codehash ${oxideWithdrawer.address}`]: vault.codeHash }, /oxideWithdrawer code hash differs/],
  ] as [Record<string, string>, RegExp][]) {
    castAnswers(bin, { ...chain, ...changed });
    assert.throws(() => publish(null), message);
  }
  const log = t.mock.method(console, 'error', () => {});
  const moves = () =>
    log.mock.calls.map(call => String(call.arguments[0])).filter(line => line.includes('moved from jar'));
  castAnswers(bin, chain);
  const published = publish(null);
  const record = readFees(catalog, published);
  assert.equal(record.fpcBeneficiary, fpcBeneficiary);
  assert.deepEqual(record.relay, relaySeed);
  assert.deepEqual(record.observed, { block: '7' });
  // The same run again publishes nothing, and reads no chain for it.
  castAnswers(bin, {});
  assert.deepEqual(publish(published), published);
  assert.deepEqual(moves(), []);

  // The operator has to empty the jar and the fee splitter that the run moved from.
  castAnswers(bin, chainOf(moved.evidence, at('7')));
  assert.equal(readFees(catalog, publish(published, moved.evidence, at('7'))).jar, moved.evidence.jar);
  const [notice] = moves();
  assert.ok(notice?.includes(`moved from jar ${jar} to ${moved.evidence.jar}`));
  assert.ok(notice?.includes(`FeeSplitter ${feeSplitter}`));
});

test('fees require no other unit, and name the fee splitter and the setter', () => {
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
    () => store.addRecord(feesUnit, 'fee-v2', feesCandidate({ contracts: { feeSplitter: feesContract('6') } })),
    /fees contracts must be feeJarThresholdSetter, feeSplitter/,
  );
});
