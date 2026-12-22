import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Entry, requireFeaturesKept } from '../composer/compose_deployment.js';
import { upsertEnvironmentRelease, upsertRelease } from '../composer/publish_deployment_manifest.js';
import { addBridge, addFeature, dependsOn, featureSeed, hex, memoryStore, portal } from './fixtures.js';

type Json = Record<string, unknown>;

// The entry of a deployment with one bridge, reduced to the fields that these tests compare.
const bridge = { bridgeId: 'brg-dai-v1', key: 'dai', portal, proverSubsidy: hex('9', 40) };
const entry = {
  deploymentId: 'dep-v1',
  deploymentType: 'oxide-app',
  withdrawalProtocol: 'l1-operation',
  warnings: [],
  gitSha: 'b'.repeat(40),
  deployedAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  bridges: [bridge],
  features: { 'fea-multistep-v1': { project: 'multistep', contracts: { multiStepExecutor: hex('4', 40) } } },
} as unknown as Entry;

// A published release of the same deployment that names its withdrawal executors, the subsidies of its withdrawals and
// deposits, and an escrow feature.
const retired = {
  plainWithdrawalExecutor: hex('1', 40),
  stablecoinWithdrawalExecutor: hex('2', 40),
  withdrawalSubsidy: hex('5', 40),
  stablecoinWithdrawalSubsidy: hex('6', 40),
  depositSubsidy: hex('7', 40),
};
const retiredFeature = {
  'fea-swap-v1': { project: 'swap', contracts: { swapEscrowFactory: hex('3', 40) } },
};
const revisions = [
  {
    updatedAt: '2026-10-01T00:00:00.000Z',
    gitSha: 'c'.repeat(40),
    bridges: [{ bridgeId: 'brg-dai-v1', key: 'dai', ...retired }],
  },
];
const stored = (label: string) => {
  const { warnings: _, ...published } = entry as unknown as Json;
  return {
    ...published,
    gitSha: 'a'.repeat(40),
    updatedAt: '2026-11-01T00:00:00.000Z',
    bridges: [{ ...bridge, ...retired }],
    features: { ...(entry as unknown as { features: Json }).features, ...retiredFeature },
    label,
    revisions,
  };
};

test('a deployment whose published release names retired contracts republishes without them, and its revisions keep them', () => {
  const manifest = (label: string) => ({ schemaVersion: '5', deployments: [stored(label)] });
  for (const { release, releases } of [
    upsertRelease(manifest('v6.0.0'), entry, '6'),
    upsertEnvironmentRelease(manifest('dep-v1'), entry),
  ]) {
    assert.deepEqual(releases.deployments, [release]);
    assert.deepEqual(release.bridges, entry.bridges);
    assert.deepEqual(release.features, entry.features);
    assert.deepEqual(release.revisions, [
      ...revisions,
      {
        updatedAt: '2026-11-01T00:00:00.000Z',
        gitSha: 'a'.repeat(40),
        features: retiredFeature,
        bridges: [{ bridgeId: 'brg-dai-v1', key: 'dai', ...retired }],
      },
    ]);
  }
});

test('a published release keeps its retired contracts and its revisions when the manifest gains another deployment', () => {
  const other = { ...entry, deploymentId: 'dep-v2' } as Entry;
  const { releases } = upsertRelease({ schemaVersion: '5', deployments: [stored('v6.0.0')] }, other, '6');
  assert.deepEqual(releases.deployments[0], stored('v6.0.0'));
});

test('a deployment drops a feature only once the module of its project is deleted', () => {
  const store = memoryStore();
  const { ref } = addBridge(store, 'brg-dai-v1');
  const feature = (project: string) => {
    const id = `fea-${project}-v1`;
    const seed = { ...featureSeed({ source: 'brg-dai-v1' }), project };
    return dependsOn(store, 'exact', addFeature(store, id, { source: { id: 'brg-dai-v1', ref } }, { project, seed }));
  };
  const stored = { 'feature:fea-multistep-v1': feature('multistep'), 'feature:fea-swap-v1': feature('swap') };
  const { 'feature:fea-swap-v1': swap, ...live } = stored;
  requireFeaturesKept(store, 'dep-v1', stored, stored);
  requireFeaturesKept(store, 'dep-v1', stored, live);
  assert.throws(
    () => requireFeaturesKept(store, 'dep-v1', stored, { 'feature:fea-swap-v1': swap }),
    /fea-multistep-v1 is a feature of dep-v1; a deployment cannot drop a feature/,
  );
});
