import { loadProject } from 'etherplan';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { type Records, buildEntry } from '../composer/compose_deployment.js';
import { declaredVariables, featureModuleDirectory } from '../feature/feature_seed.js';
import { relayFields } from '../feature/relay_feature.js';
import { root } from '../lib/commands.js';
import { ethpvars } from '../names/common.js';
import { hex } from './fixtures.js';

const variables = {
  relayVaultAddress: hex('a', 40),
  relayVaultCodeHash: hex('b', 64),
  relayExecutorAddress: hex('c', 40),
  relayExecutorCodeHash: hex('d', 64),
  relayLedger: hex('1', 64),
  relaySponsor: hex('2', 64),
};
const adapter = hex('e', 40);
const relayFeature = (overrides: Record<string, unknown> = {}) => ({
  id: 'fea-relay',
  project: 'relay',
  requires: {},
  seed: { variables: { ...variables, ...overrides } },
  contracts: { relayWithdrawalAdapter: { address: adapter, created: [] } },
});
const skyFeature = { id: 'fea-sky', project: 'sky', requires: {}, seed: { variables: {} }, contracts: {} };
const relay = {
  ledger: variables.relayLedger,
  sponsor: variables.relaySponsor,
  vault: variables.relayVaultAddress,
  executor: variables.relayExecutorAddress,
  exitAdapter: adapter,
};

test('the relay module deploys the adapter and checks the vault against the ledger and the executor', async () => {
  const directory = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'oxide-relay-module-')));
  const file = path.join(directory, 'main.ethp');
  try {
    writeFileSync(
      file,
      `chain_id = 11155111\nmodule "relay" {\n  source = ${JSON.stringify(
        path.relative(directory, featureModuleDirectory('relay')),
      )}\n` +
        Object.entries({ mixer: 'oxide/test/fea-relay', ...variables })
          .map(([name, value]) => `  ${name} = ${JSON.stringify(value)}`)
          .join('\n') +
        '\n}\n',
    );
    const { spec } = await loadProject(file, { env: {} });
    const resources = spec.modules!.instances[0]!.resources;
    assert.deepEqual(Object.keys(resources.contract ?? {}), ['relayWithdrawalAdapter']);
    assert.deepEqual(Object.keys(resources.external ?? {}).sort(), ['relayExecutor', 'relayVault']);
    const vault = Object.entries(spec.externals ?? {}).find(([id]) => id.endsWith('relayVault'))![1];
    assert.deepEqual(Object.keys(vault.checks ?? {}).sort(), ['EXECUTOR', 'LEDGER']);
    assert.equal(vault.checks!.LEDGER, variables.relayLedger);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the root deploys the relay feature of its inputs, and none without one', async () => {
  const main = path.join(root, 'etherplan/deployment/main.ethp');
  const inputs = JSON.parse(readFileSync(path.join(root, 'src/test/fixtures/root-inputs.json'), 'utf8'));
  const directory = mkdtempSync(path.join(os.tmpdir(), 'oxide-relay-root-'));
  const relayOf = async (relayFeatures?: Record<string, unknown>) => {
    const file = path.join(directory, 'root.ethpvars');
    const declared = declaredVariables(path.dirname(main));
    const values = Object.entries({ ...inputs, relayFeatures }).filter(([name]) => declared.has(name));
    writeFileSync(file, ethpvars(Object.fromEntries(values)));
    const { spec } = await loadProject(main, { workspace: 'default', varFiles: [file] });
    return spec.modules!.instances.filter(item => String(item.path[0]) === 'relay');
  };
  try {
    // The fixture is a root from before the relay feature: it has no `relayFeatures`.
    assert.deepEqual(await relayOf(), []);
    const [instance] = await relayOf({ relay: { mixer: 'oxide/test/fea-relay', ...variables } });
    assert.ok(instance!.resources.contract?.relayWithdrawalAdapter);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a deployment publishes the relay of its relay feature', () => {
  assert.equal(relayFields([]), undefined);
  assert.equal(relayFields([skyFeature]), undefined);
  assert.deepEqual(relayFields([skyFeature, relayFeature()]), relay);
  for (const [features, message] of [
    [[relayFeature(), { ...relayFeature(), id: 'fea-relay-2' }], /more than one relay feature/],
    [[{ ...relayFeature(), contracts: {} }], /deployed no relayWithdrawalAdapter/],
    [[relayFeature({ relaySponsor: hex('0', 64) })], /relaySponsor is zero/],
    [[relayFeature({ relayLedger: hex('1', 40) })], /invalid relay feature relayLedger/],
    [[relayFeature({ relayVaultAddress: undefined })], /invalid relay feature relayVaultAddress/],
    [[relayFeature({ relayExecutorAddress: hex('0', 40) })], /relayExecutorAddress is zero/],
  ] as const) {
    assert.throws(() => relayFields(features as never), message);
  }
});

test('the entry of a deployment carries `relay` only with a relay feature', () => {
  const records = (features: unknown[]) =>
    ({
      request: { deploymentId: 'app-test', deploymentType: 'oxide-app' },
      bridges: [{ key: null, bridge: { id: 'brg-dai', l1ChainId: 11155111, rollupVersion: '1' } }],
      oxide: { pcr0: '0xAB' },
      features: features.map(feature => ({ feature })),
    } as unknown as Records);
  const meta = { gitSha: 'a'.repeat(40), deployedAt: 'now', updatedAt: 'now' };
  const entry = buildEntry(records([relayFeature()]), { warnings: [] }, meta);
  assert.deepEqual(entry.relay, relay);
  assert.equal(entry.features!['fea-relay']!.contracts.relayWithdrawalAdapter, adapter);
  assert.ok(!('relay' in buildEntry(records([skyFeature]), { warnings: [] }, meta)));
});
