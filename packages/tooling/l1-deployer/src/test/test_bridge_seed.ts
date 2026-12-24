import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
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
import { type ClaimFpcSeed, findClaimFpcSeed } from '../bridge/claim_fpc_seed.js';
import { bridgeInputs } from '../bridge/prepare_bridge_inputs.js';
import { environmentsDirectory } from '../lib/commands.js';
import { anchorSha256, unitDirectory } from '../lib/unit_record.js';
import { addBridge, bridgeCandidate, claimFpcSeed, hex, memoryStore } from './fixtures.js';

type Json = Record<string, unknown>;

const seeds = path.join(environmentsDirectory(), 'deployments/seeds');
const readGadgets = (environment: string, file: string) =>
  JSON.parse(readFileSync(path.join(seeds, environment, 'bridge-gadgets', file), 'utf8')) as Json;

test('every bridge gadgets seed parses to its own values', () => {
  const environments = readdirSync(seeds).filter(environment =>
    existsSync(path.join(seeds, environment, 'bridge-gadgets')),
  );
  assert.deepEqual(environments.sort(), ['devnext', 'v6-dev', 'v6-prod', 'v6-staging']);
  for (const environment of environments)
    for (const file of readdirSync(path.join(seeds, environment, 'bridge-gadgets')))
      assert.deepEqual(parseBridgeGadgets(readGadgets(environment, file)), readGadgets(environment, file), file);
});

test('a bridge gadgets seed holds exactly the settings that the deployer reads', () => {
  const dai = readGadgets('v6-prod', 'brg-dai-v6.json');
  const { withdrawalPriceFeedCodeHash: _, ...incomplete } = dai;
  const cases: [Json, RegExp][] = [
    [{ ...dai, token: {} }, /bridge gadgets seed must contain exactly/],
    [incomplete, /bridge gadgets seed must contain exactly/],
    [{ ...dai, withdrawalPriceFeedAddress: 'PENDING_PRICE_FEED' }, /withdrawalPriceFeedAddress/],
  ];
  for (const [seed, error] of cases) assert.throws(() => parseBridgeGadgets(seed), error);
});

test('zk.money deploys no gadgets for a bridge without a gadgets seed, such as the WBTC bridge', () => {
  assert.throws(() => readBridgeGadgets('v6-prod', 'brg-wbtc-v6'), /missing checked-in bridge gadgets seed/);
  assert.equal(findClaimFpcSeed('v6-prod', 'brg-wbtc-v6'), null);
});

test('a bridge without a ClaimFPC has no FPC funder', async () => {
  const gadgets = readBridgeGadgets('v6-prod', 'brg-dai-v6');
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
  const derived = { address: hex('9', 64), configHash: hex('a', 64) };
  const inputs = (claimFpc: ClaimFpcSeed | null) =>
    bridgeInputs(
      'v6-prod',
      'brg-dai-v6',
      common,
      oxide,
      memoryStore('v6-prod'),
      async () => derived,
      gadgets,
      claimFpc,
    );
  const funded = await inputs(claimFpcSeed);
  const unfunded = await inputs(null);
  assert.equal(funded.variables.fpcBeneficiary, derived.address);
  assert.deepEqual(funded.evidence.claimFpc, { ...claimFpcSeed, ...derived });
  assert.equal(unfunded.variables.fpcBeneficiary, null);
  assert.equal(unfunded.evidence.claimFpc, null);
  // The bridge's token and its code hash are the ones that the bridges file lists, in its case.
  assert.equal(funded.variables.underlyingAddress, oxide.underlying);
  assert.equal(funded.variables.underlyingCodeHash, oxide.underlyingCodeHash);
  // Only the ClaimFPC address differs between the two bridges' module inputs.
  assert.deepEqual({ ...unfunded.variables, fpcBeneficiary: funded.variables.fpcBeneficiary }, funded.variables);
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

// Revisions of two bridges, as dev and prod hold them: their fixed values and anchors include the seed of Oxide that
// their first revision republished. They also hold `legacyFields`, which `BridgeBody` does not have, and a ClaimFPC that
// a password configured, whose address commits to no config.
const receipts = [
  ['v6-dev', 'brg-dai-globals', 'efee1c08b1205e078c9ad71f9a5efb72f9e825195f3dd21801a9a504ada6eb6d'],
  ['v6-prod', 'brg-dai-v6', 'a971934751dd7b025277e35f01e1830a8cfd722307761615ba3d8537fe8d4760'],
] as const;

const legacyFields = [
  'ownerCalls',
  'withdrawalSubsidy',
  'stablecoinWithdrawalSubsidy',
  'plainWithdrawalExecutor',
  'stablecoinWithdrawalExecutor',
];

test('a bridge whose receipt holds a republished seed and legacy fields keeps only the seed, so a run needs no new bridge ID', () => {
  for (const [environment, id, sha256] of receipts) {
    const store = memoryStore(environment);
    const bytes = readFileSync(new URL(`fixtures/receipts/${environment}-${id}.json`, import.meta.url));
    const ref = store.addBytes(unitDirectory('bridge', id), bytes);
    assert.equal(ref.sha256, sha256);
    store.setCurrent(unitDirectory('bridge', id), ref);
    const current = readBridge(store, ref);
    assert.ok(current.seed, `${id} has a seed`);
    assert.deepEqual(Object.keys(current.claimFpc!), ['beneficiary', 'classId', 'salt']);
    const { anchorSha256: anchor, seed } = current;
    // A run's facts: the same bridge and gadgets, with no seed and none of the legacy fields.
    const body = Object.fromEntries(
      Object.entries(current).filter(
        ([key]) =>
          ![
            'kind',
            'id',
            'environment',
            'stage',
            'anchorSha256',
            'previous',
            'requires',
            'seed',
            ...legacyFields,
          ].includes(key),
      ),
    ) as unknown as BridgeBody;
    assert.notEqual(anchorSha256(bridgeUnit, body, {}), anchor, 'without the seed, the anchor would change');
    // The run verifies the same facts again, so it publishes nothing.
    assert.deepEqual(unchangedBridge(store, id, body), ref);
    assert.ok(
      legacyFields.every(name => name in current),
      `${id} has the legacy fields`,
    );
    // A run that deploys another ClaimFPC and its FPC funder publishes a revision with the same seed and anchor, and
    // without the legacy fields.
    const claimFpc = { beneficiary: hex('4', 64), classId: hex('5', 64), salt: hex('6', 64), configHash: hex('7', 64) };
    const moved = { ...body, fpcFunder: hex('d', 40), claimFpc };
    const next = readBridge(store, publishBridgeFacts(store, id, moved));
    assert.deepEqual(next.claimFpc, claimFpc);
    assert.deepEqual(next.previous, ref);
    assert.deepEqual(next.seed, seed);
    assert.equal(next.anchorSha256, anchor);
    assert.equal(next.fpcFunder, hex('d', 40));
    assert.deepEqual(
      legacyFields.filter(name => name in next),
      [],
    );
    assert.deepEqual(Object.keys(next.gadgetDeployment), ['fpcFunder']);
    // A bridge first recorded now has no seed.
    const fresh = readBridge(store, publishBridgeFacts(store, `${id}-new`, body));
    assert.equal(fresh.seed, undefined);
    assert.equal(fresh.anchorSha256, anchorSha256(bridgeUnit, body, {}));
  }
});
