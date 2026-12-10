import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { parseBridgeGadgets, readBridgeGadgets } from '../bridge/bridge_gadgets_seed.js';
import {
  type BridgeBody,
  bridgeUnit,
  publishBridgeFacts,
  readBridge,
  unchangedBridge,
} from '../bridge/bridge_receipt.js';
import type { OxideBridge } from '../bridge/bridges_file.js';
import { findClaimFpcSeed, readClaimFpcSeed } from '../bridge/claim_fpc_seed.js';
import { bridgeInputs, withdrawalSubsidyPricing } from '../bridge/prepare_bridge_inputs.js';
import { forwardingTableBeneficiary } from '../forwarding_table/forwarding_table.js';
import { environmentsDirectory } from '../lib/commands.js';
import { anchorSha256, unitDirectory } from '../lib/unit_record.js';
import { addBridge, bridgeCandidate, hex, memoryStore } from './fixtures.js';

type Json = Record<string, unknown>;

const seeds = path.join(environmentsDirectory(), 'deployments/seeds');
const readGadgets = (environment: string, file: string) =>
  JSON.parse(readFileSync(path.join(seeds, environment, 'bridge-gadgets', file), 'utf8')) as Json & { pricing: Json };

test('every bridge gadgets seed parses to its own values', () => {
  const environments = readdirSync(seeds).filter(environment =>
    existsSync(path.join(seeds, environment, 'bridge-gadgets')),
  );
  assert.deepEqual(environments.sort(), ['devnext', 'postquantum', 'v6-dev', 'v6-prod', 'v6-staging']);
  for (const environment of environments)
    for (const file of readdirSync(path.join(seeds, environment, 'bridge-gadgets')))
      assert.deepEqual(parseBridgeGadgets(readGadgets(environment, file)), readGadgets(environment, file), file);
});

test('a bridge gadgets seed holds exactly the settings that the deployer reads', () => {
  const dai = readGadgets('v6-prod', 'brg-dai-v6.json');
  const { maxSubsidyPerRefund: _, ...incomplete } = dai.pricing;
  const cases: [Json, RegExp][] = [
    [{ ...dai, token: {} }, /bridge gadgets seed must contain exactly/],
    [{ ...dai, pricing: incomplete }, /pricing must contain exactly/],
    [{ ...dai, pricing: { ...dai.pricing, subsidyPerProverClaim: '0' } }, /pricing must contain exactly/],
    [{ ...dai, pricing: { ...dai.pricing, maxSubsidyPerRefund: '-1' } }, /maxSubsidyPerRefund/],
    [{ ...dai, withdrawalSubsidyEnabled: 'true' }, /invalid withdrawalSubsidyEnabled/],
    [{ ...dai, withdrawalFee: 'PENDING_WITHDRAWAL_FEE' }, /withdrawalFee/],
  ];
  for (const [seed, error] of cases) assert.throws(() => parseBridgeGadgets(seed), error);
});

test('zk.money deploys no gadgets for a bridge without a gadgets seed, such as the WETH bridge', () => {
  assert.throws(() => readBridgeGadgets('v6-prod', 'brg-weth-v6'), /missing checked-in bridge gadgets seed/);
  assert.equal(findClaimFpcSeed('v6-prod', 'brg-weth-v6'), null);
});

test('with the withdrawal subsidy off, both withdrawal subsidies pay nothing', () => {
  const gadgets = readBridgeGadgets('v6-prod', 'brg-dai-v6');
  const zero = { startPriceWei: '0', maxSubsidy: '0' };
  assert.deepEqual(withdrawalSubsidyPricing({ ...gadgets, withdrawalSubsidyEnabled: false }), {
    withdrawalFlowPricing: [zero, zero, zero, zero],
    stablecoinWithdrawalPricing: zero,
  });
  assert.deepEqual(withdrawalSubsidyPricing(gadgets).stablecoinWithdrawalPricing, {
    startPriceWei: gadgets.pricing.stablecoinWithdrawalSubsidyStartPriceWei,
    maxSubsidy: gadgets.pricing.maxSubsidyPerStablecoinWithdrawal,
  });
});

test("a bridge without a ClaimFPC has no FPC funder, and its withdrawal executors pay the fees' jar", async t => {
  const gadgets = readBridgeGadgets('v6-prod', 'brg-dai-v6');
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
    rollupVersion: '2070860440',
    rollup: hex('4', 40),
    portalOwner: hex('5', 40),
  };
  const oxide = {
    underlying: '0x6b175474e89094c44da98b954eedeac495271d0f',
    underlyingCodeHash: hex('1', 64),
    portal: hex('6', 40),
    portalCodeHash: hex('7', 64),
    l2Token: hex('8', 64),
  } as unknown as OxideBridge;
  const jar = hex('9', 40);
  const inputs = (claimFpc: ReturnType<typeof findClaimFpcSeed>) =>
    bridgeInputs('v6-prod', 'brg-dai-v6', common, oxide, memoryStore('v6-prod'), jar, gadgets, claimFpc);
  const funded = await inputs(readClaimFpcSeed('v6-prod', 'brg-dai-v6'));
  const unfunded = await inputs(null);
  assert.match(funded.fpcFunder!, /^0x[0-9a-fA-F]{40}$/);
  assert.equal(unfunded.fpcFunder, null);
  assert.equal(unfunded.variables.fpcBeneficiary, null);
  assert.equal(unfunded.evidence.claimFpc, null);
  assert.equal(unfunded.evidence.fpcFunder, null);
  // The bridge's token and its code hash are the ones that the bridges file lists, in its case.
  assert.equal(funded.variables.underlyingAddress, oxide.underlying);
  assert.equal(funded.variables.underlyingCodeHash, oxide.underlyingCodeHash);
  assert.equal(funded.variables.plainWithdrawalExecutorFee, gadgets.withdrawalFee);
  // The executors pay the jar either way, so they keep the runtimes of the bridge with a funder.
  assert.equal(unfunded.evidence.withdrawalFeeBeneficiary, jar);
  assert.deepEqual(unfunded.evidence.pins, funded.evidence.pins);
  // Only the ClaimFPC address differs between the two bridges' module inputs.
  assert.deepEqual({ ...unfunded.variables, fpcBeneficiary: funded.variables.fpcBeneficiary }, funded.variables);
  // A new forwarding table's first beneficiary is the funder of its beneficiary row's bridge.
  assert.equal(forwardingTableBeneficiary(funded), funded.fpcFunder!.toLowerCase());
  assert.throws(() => forwardingTableBeneficiary(unfunded), /bridge brg-dai-v6 has no FPC funder/);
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

// The current revisions of three bridges, as dev, staging and prod hold them: their fixed values and anchors include
// the seed of Oxide that their first revision republished.
const receipts = [
  ['v6-dev', 'brg-dai-globals', 'efee1c08b1205e078c9ad71f9a5efb72f9e825195f3dd21801a9a504ada6eb6d'],
  ['v6-staging', 'brg-tst-v6b', 'aa8b2c365eccebe0be9ad8ab1a83d16f440bfc76b722263e90af56e271d3bfbf'],
  ['v6-prod', 'brg-dai-v6', 'a971934751dd7b025277e35f01e1830a8cfd722307761615ba3d8537fe8d4760'],
] as const;

test('a bridge whose receipt holds a republished seed keeps it, so a run needs no new bridge ID', () => {
  for (const [environment, id, sha256] of receipts) {
    const store = memoryStore(environment);
    const bytes = readFileSync(new URL(`fixtures/receipts/${environment}-${id}.json`, import.meta.url));
    const ref = store.addBytes(unitDirectory('bridge', id), bytes);
    assert.equal(ref.sha256, sha256);
    store.setCurrent(unitDirectory('bridge', id), ref);
    const current = readBridge(store, ref);
    assert.ok(current.seed, `${id} has a seed`);
    const { anchorSha256: anchor, seed } = current;
    // A run's facts: the same bridge and gadgets, with no seed.
    const body = Object.fromEntries(
      Object.entries(current).filter(
        ([key]) =>
          !['kind', 'id', 'environment', 'stage', 'anchorSha256', 'previous', 'requires', 'seed'].includes(key),
      ),
    ) as unknown as BridgeBody;
    assert.notEqual(anchorSha256(bridgeUnit, body, {}), anchor, 'without the seed, the anchor would change');
    // The run verifies the same facts again, so it publishes nothing.
    assert.deepEqual(unchangedBridge(store, id, body), ref);
    // A run that deploys another withdrawal executor publishes a revision with the same seed and anchor.
    const moved = { ...body, plainWithdrawalExecutor: hex('d', 40) };
    const next = readBridge(store, publishBridgeFacts(store, id, moved));
    assert.deepEqual(next.previous, ref);
    assert.deepEqual(next.seed, seed);
    assert.equal(next.anchorSha256, anchor);
    assert.equal(next.plainWithdrawalExecutor, hex('d', 40));
    // A bridge first recorded now has no seed.
    const fresh = readBridge(store, publishBridgeFacts(store, `${id}-new`, body));
    assert.equal(fresh.seed, undefined);
    assert.equal(fresh.anchorSha256, anchorSha256(bridgeUnit, body, {}));
  }
});
