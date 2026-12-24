import assert from 'node:assert/strict';
import { test } from 'node:test';

import { namehash } from 'viem/ens';

import type { AppEntry } from '../composer/compose_deployment.js';
import { ensPublicDocuments } from '../operations/ens_cutover.js';

type Published = { deploymentId: string; ensDomain: string; ensNode: string };

const entry = { deploymentId: 'dep-zkp2', chainId: '11155111', ensDomain: '', ensNode: '' } as unknown as AppEntry;
const published = (label: string, deploymentId = 'dep-zkp2') => ({
  ...entry,
  deploymentId,
  label,
  updatedAt: '2026-12-09T18:25:16.242Z',
});
const documents = (): unknown[] => [
  { schemaVersion: '5', deployments: [published('v6.0.0', 'dep-zkp1'), published('v6.0.1')] },
  published('v6.0.1'),
  { schemaVersion: '5', deployments: [published('dep-zkp1', 'dep-zkp1'), published('dep-zkp2')] },
];

test('ENS metadata lands on the deployment in all three public objects and nowhere else', () => {
  const [apps, current, releases] = ensPublicDocuments(entry, 'oxidepoc.eth', 'v6.0.1', documents()) as [
    { deployments: Published[] },
    Published,
    { deployments: Published[] },
  ];
  for (const item of [apps.deployments[1]!, current, releases.deployments[1]!]) {
    assert.equal(item.ensDomain, 'oxidepoc.eth');
    assert.equal(item.ensNode, namehash('oxidepoc.eth'));
  }
  for (const item of [apps.deployments[0]!, releases.deployments[0]!]) assert.equal(item.ensDomain, '');
});

test('ENS metadata refuses a public object that selects another deployment or label', () => {
  const other = documents();
  other[1] = published('v6.0.1', 'dep-zkp1');
  assert.throws(() => ensPublicDocuments(entry, 'oxidepoc.eth', 'v6.0.1', other), /another deployment is selected/);
  assert.throws(() => ensPublicDocuments(entry, 'oxidepoc.eth', 'v6.0.2', documents()), /reviewed label/);
});
