import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { readBridge } from '../bridge/bridge_receipt.js';
import type { OxideBridge } from '../bridge/bridges_file.js';
import { findClaimFpcSeed, readClaimFpcSeed } from '../bridge/claim_fpc_seed.js';
import {
  bridgeGadgetFields,
  deploymentSeedBytes,
  parseSeedDocument,
  parseSeedFile,
  seedsDirectory,
  withBridgeFactory,
} from '../bridge/parse_bridge_seed.js';
import { bridgeInputs } from '../bridge/prepare_bridge_inputs.js';
import { forwardingTableBeneficiary } from '../forwarding_table/forwarding_table.js';
import { l1Artifacts } from '../lib/commands.js';
import { addBridge, bridgeCandidate, hex, memoryStore } from './fixtures.js';

type Json = Record<string, unknown>;

const readSeed = (environment: string, file: string) =>
  JSON.parse(readFileSync(path.join(seedsDirectory(), environment, 'bridges', file), 'utf8')) as Json & {
    deployment: Json;
    policies: { pricing: Json };
  };
const unpriced = {
  withdrawalSubsidyStartPriceWei: '0',
  stablecoinWithdrawalSubsidyStartPriceWei: '0',
  refundSubsidyStartPriceWei: '0',
  maxSubsidyPerWithdrawal: '0',
  maxSubsidyPerStablecoinWithdrawal: '0',
  maxSubsidyPerRefund: '0',
  subsidyPerProverClaim: '0',
};
// The forge output of @obsidion/l1-contracts that a bridge's inputs read. A checkout may hold no build of it.
const built = () =>
  ['FPCFunderDAI', 'PlainWithdrawalExecutor', 'PlainWithdrawalSubsidy'].every(name =>
    existsSync(path.join(l1Artifacts, `${name}.sol/${name}.json`)),
  );

test('every v6 bridge seed of Oxide parses to its own values and publishes the deployment bytes that it names', () => {
  for (const environment of ['v6-dev', 'v6-staging', 'v6-prod'])
    for (const file of readdirSync(path.join(seedsDirectory(), environment, 'bridges'))) {
      const { claimFpc: _, ...seed } = readSeed(environment, file);
      const parsed = parseSeedFile(readSeed(environment, file));
      // The deployer reads neither a deposit policy nor Oxide's ClaimFPC, and a pricing field that a seed leaves out
      // pays nothing.
      assert.deepEqual(
        parsed,
        { ...seed, policies: { pricing: { ...unpriced, ...seed.policies.pricing } } },
        `${environment} ${file}`,
      );
      // The published bytes, whose hash is fixed for the bridge, are the seed's deployment with the run's factory.
      const deployment = Object.entries(seed.deployment);
      deployment.splice(2, 0, ['bridgeFactory', 'bfc-v6']);
      assert.equal(
        deploymentSeedBytes(withBridgeFactory(parsed, 'bfc-v6')).toString(),
        `${JSON.stringify(Object.fromEntries(deployment), null, 2)}\n`,
        `${environment} ${file}`,
      );
    }
});

test("the WETH bridge has no ClaimFPC seed, and Oxide's seed of it no withdrawal executor fields and no subsidy pricing", () => {
  const weth = withBridgeFactory(parseSeedFile(readSeed('v6-prod', 'brg-weth-v6.json')), 'bfc-v6');
  assert.equal(findClaimFpcSeed('v6-prod', 'brg-weth-v6'), null);
  assert.deepEqual(weth.policies.pricing, unpriced);
  assert.throws(
    () => bridgeGadgetFields(weth.deployment, 'brg-weth-v6'),
    /the seed of bridge brg-weth-v6 has no withdrawal executor fields/,
  );
});

test('a bridge seed carries only the sections, policies, pricing and gadget fields that the deployer knows', () => {
  const dai = readSeed('v6-prod', 'brg-dai-v6.json');
  const pricing = dai.policies.pricing;
  const cases: [Json, RegExp][] = [
    [{ ...dai, fees: {} }, /must contain deployment, policies and token, and can contain claimFpc/],
    [{ ...dai, policies: { pricing, rewards: {} } }, /policies must contain pricing, and can contain deposits/],
    [{ ...dai, policies: {} }, /policies must contain pricing, and can contain deposits/],
    [
      { ...dai, policies: { pricing: { ...pricing, depositFee: '1' } } },
      /policies.pricing has unexpected fields: depositFee/,
    ],
    [{ ...dai, policies: { pricing: { ...pricing, maxSubsidyPerRefund: '-1' } } }, /maxSubsidyPerRefund/],
    [{ ...dai, deployment: { ...dai.deployment, withdrawalFee: undefined } }, /must have all of .* or none/],
  ];
  for (const [seed, error] of cases) assert.throws(() => parseSeedFile(JSON.parse(JSON.stringify(seed))), error);
});

test("a bridge without a ClaimFPC has no FPC funder, and its withdrawal executors pay the fees' jar", async t => {
  if (!built()) {
    t.skip('needs the forge output of @obsidion/l1-contracts');
    return;
  }
  const seed = readSeed('v6-prod', 'brg-dai-v6.json');
  const document = parseSeedDocument({ ...seed, deployment: { ...seed.deployment, bridgeFactory: 'bfc-v6' } });
  const deployment = document.deployment;
  // A fake `cast` answers the decimals of the underlying token.
  const directory = mkdtempSync(path.join(os.tmpdir(), 'zkmoney-bridge-inputs-'));
  const environment = { PATH: process.env.PATH, ETH_RPC_URL: process.env.ETH_RPC_URL };
  t.after(() => {
    for (const [key, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  });
  writeFileSync(path.join(directory, 'cast'), '#!/bin/sh\necho 18\n', { mode: 0o755 });
  Object.assign(process.env, {
    PATH: `${directory}${path.delimiter}${environment.PATH ?? ''}`,
    ETH_RPC_URL: 'http://127.0.0.1:1',
  });
  const common = {
    chainId: 1,
    registryAddress: hex('2', 40),
    registryCodeHash: hex('3', 64),
    rollupVersion: deployment.rollupVersion,
    rollup: hex('4', 40),
    portalOwner: hex('5', 40),
  };
  const oxide = {
    underlying: deployment.underlyingAddress,
    underlyingCodeHash: deployment.underlyingCodeHash,
    portal: hex('6', 40),
    portalCodeHash: hex('7', 64),
    l2Token: hex('8', 64),
    l2TokenImmutables: { maxNoteAmount: deployment.txAmountCap },
  } as unknown as OxideBridge;
  const jar = hex('9', 40);
  const inputs = (claimFpc: ReturnType<typeof findClaimFpcSeed>) =>
    bridgeInputs('v6-prod', 'brg-dai-v6', 'bfc-v6', common, oxide, memoryStore('v6-prod'), jar, document, claimFpc);
  const funded = await inputs(readClaimFpcSeed('v6-prod', 'brg-dai-v6'));
  const unfunded = await inputs(null);
  assert.match(funded.fpcFunder!, /^0x[0-9a-fA-F]{40}$/);
  assert.equal(unfunded.fpcFunder, null);
  assert.equal(unfunded.variables.fpcBeneficiary, null);
  assert.equal(unfunded.evidence.claimFpc, null);
  assert.equal(unfunded.evidence.fpcFunder, null);
  // The executors pay the jar either way, so they keep the runtimes of the bridge with a funder.
  assert.equal(unfunded.evidence.withdrawalFeeBeneficiary, jar);
  assert.deepEqual(unfunded.evidence.pins, funded.evidence.pins);
  // Only the ClaimFPC address differs between the two bridges' module inputs.
  assert.deepEqual({ ...unfunded.variables, fpcBeneficiary: funded.variables.fpcBeneficiary }, funded.variables);
  // A new forwarding table's first beneficiary is the funder of its beneficiary row's bridge.
  assert.equal(forwardingTableBeneficiary(funded), funded.fpcFunder!.toLowerCase());
  assert.throws(() => forwardingTableBeneficiary(unfunded), /bridge brg-dai-v6 has no FPC funder/);
});

test('a missing pricing field is "0", unless the seed turns the withdrawal subsidy on', () => {
  const weth = readSeed('v6-prod', 'brg-weth-v6.json');
  const partial = parseSeedFile({ ...weth, policies: { pricing: { maxSubsidyPerRefund: '5' } } });
  assert.deepEqual(partial.policies.pricing, { ...unpriced, maxSubsidyPerRefund: '5' });
  const dai = readSeed('v6-prod', 'brg-dai-v6.json');
  assert.equal(dai.deployment.withdrawalSubsidyEnabled, true);
  const { maxSubsidyPerRefund: _, ...incomplete } = dai.policies.pricing;
  assert.throws(
    () => parseSeedFile({ ...dai, policies: { ...dai.policies, pricing: incomplete } }),
    /withdrawal subsidy on misses maxSubsidyPerRefund/,
  );
  // With the subsidy off, a seed that keeps the gadget fields may still leave pricing fields out.
  const off = { ...dai, deployment: { ...dai.deployment, withdrawalSubsidyEnabled: false } };
  assert.equal(
    parseSeedFile({ ...off, policies: { ...dai.policies, pricing: incomplete } }).policies.pricing.maxSubsidyPerRefund,
    '0',
  );
});

test('a bridge record has an FPC funder, its ClaimFPC and its creation proof, or none of them', () => {
  const store = memoryStore();
  const { gadgetDeployment } = bridgeCandidate('brg-weth-v1', { key: '', sha256: '' } as never) as unknown as {
    gadgetDeployment: Record<string, unknown>;
  };
  const { fpcFunder: _, ...gadgetsWithoutFunder } = gadgetDeployment;
  const funderless = { fpcFunder: undefined, claimFpc: undefined, gadgetDeployment: gadgetsWithoutFunder };
  const record = readBridge(store, addBridge(store, 'brg-weth-v1', funderless).ref);
  assert.equal(record.fpcFunder, undefined);
  assert.equal(record.claimFpc, undefined);
  assert.equal(record.gadgetDeployment.fpcFunder, undefined);
  for (const [id, overrides] of [
    ['brg-noclaim-v1', { claimFpc: undefined }],
    ['brg-nofunder-v1', { fpcFunder: undefined }],
    ['brg-noproof-v1', { gadgetDeployment: gadgetsWithoutFunder }],
  ] as const)
    assert.throws(
      () => readBridge(store, addBridge(store, id, overrides).ref),
      /has an FPC funder, its ClaimFPC and its creation proof, or none of them/,
      id,
    );
});
