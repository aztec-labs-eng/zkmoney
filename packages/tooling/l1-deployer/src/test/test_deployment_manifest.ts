import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Entry } from '../composer/compose_deployment.js';
import { upsertEnvironmentRelease, upsertRelease } from '../composer/publish_deployment_manifest.js';
import { hex, portal } from './fixtures.js';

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
  bridges: [{ ...bridge, plainWithdrawalExecutor: hex('2', 40) }],
  features: { 'fea-sky-v1': { project: 'sky', contracts: { skyWithdrawalExecutor: hex('4', 40) } } },
} as unknown as Entry;

// A published release of the same deployment that names the subsidies of its withdrawals and deposits.
const subsidies = {
  withdrawalSubsidy: hex('5', 40),
  stablecoinWithdrawalSubsidy: hex('6', 40),
  depositSubsidy: hex('7', 40),
};
const skySubsidy = { skyWithdrawalExecutorSubsidy: hex('8', 40) };
const revisions = [
  {
    updatedAt: '2026-10-01T00:00:00.000Z',
    gitSha: 'c'.repeat(40),
    bridges: [{ bridgeId: 'brg-dai-v1', key: 'dai', ...subsidies }],
  },
];
const stored = (label: string) => {
  const { warnings: _, ...published } = entry as unknown as Json;
  return {
    ...published,
    gitSha: 'a'.repeat(40),
    updatedAt: '2026-11-01T00:00:00.000Z',
    bridges: [{ ...bridge, plainWithdrawalExecutor: hex('1', 40), ...subsidies }],
    features: { 'fea-sky-v1': { project: 'sky', contracts: { skyWithdrawalExecutor: hex('3', 40), ...skySubsidy } } },
    label,
    revisions,
  };
};

test('a deployment whose published release names subsidies republishes without them, and its revisions keep them', () => {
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
        features: { 'fea-sky-v1': { contracts: { skyWithdrawalExecutor: hex('3', 40), ...skySubsidy } } },
        bridges: [{ bridgeId: 'brg-dai-v1', key: 'dai', plainWithdrawalExecutor: hex('1', 40), ...subsidies }],
      },
    ]);
  }
});

test('a published release keeps its subsidies and its revisions when the manifest gains another deployment', () => {
  const other = { ...entry, deploymentId: 'dep-v2' } as Entry;
  const { releases } = upsertRelease({ schemaVersion: '5', deployments: [stored('v6.0.0')] }, other, '6');
  assert.deepEqual(releases.deployments[0], stored('v6.0.0'));
});
