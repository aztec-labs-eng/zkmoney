import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { environmentPrefix, manifests } from '../lib/aws_param_helpers.js';
import { repoRoot } from '../lib/commands.js';
import { deployTargets } from '../lib/targets.js';

type ManifestEntry = { path: string; class: string; tiers: string[] };

// The wallet's secrets manifest seeds each environment secret that the deployer reads from SSM, so the two lists must
// name the same secrets, under the parameter root of each deploy target.
test('the secrets manifest lists every environment secret of the root, for each deploy target, and nothing else', () => {
  const entries = (
    JSON.parse(readFileSync(path.join(repoRoot, 'iac/secrets/manifest.json'), 'utf8')) as { entries: ManifestEntry[] }
  ).entries.filter(entry => entry.path.startsWith('oxide-periphery/'));
  const secrets = Object.entries(manifests.root!.secrets)
    .filter(([, entry]) => entry.scope === 'environment' && !entry.ref)
    .map(([name]) => name)
    .sort();
  const expected = deployTargets().flatMap(({ oxideEnvironment, tier }) => {
    const root = environmentPrefix(oxideEnvironment);
    assert.ok(root.startsWith(`/obsidion/${tier}/`), `${root} is not below the ${tier} tier`);
    return secrets.map(name => ({
      path: `${root.slice(`/obsidion/${tier}/`.length)}/${name}`,
      class: 'secret',
      tiers: [tier],
    }));
  });
  const actual = entries.map(entry => ({ path: entry.path, class: entry.class, tiers: entry.tiers }));
  const byPath = (a: { path: string }, b: { path: string }) => a.path.localeCompare(b.path);
  assert.deepEqual(actual.sort(byPath), expected.sort(byPath));
});
