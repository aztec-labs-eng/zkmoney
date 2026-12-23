import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type BridgeReceipt, readBridge } from '../bridge/bridge_receipt.js';
import type { BridgesFile } from '../bridge/bridges_file.js';
import {
  type AppEntry,
  type Entry,
  buildEntry,
  parseRequest,
  requireFeaturesKept,
  requireRelayDeployment,
  resolveRecords,
} from '../composer/compose_deployment.js';
import { upsertEnvironmentRelease, upsertRelease } from '../composer/publish_deployment_manifest.js';
import { feesUnit } from '../fees/fees.js';
import { operatorUnit, resolveOperator } from '../resolver/operator.js';
import {
  addBridge,
  addFeature,
  dependsOn,
  featureSeed,
  feesCandidate,
  feesCandidateWithoutRelay,
  hex,
  memoryStore,
  portal,
  relaySeed,
} from './fixtures.js';
import { owner, units } from './name_fixtures.js';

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

// Oxide's bridges file with one deployment, which lists `bridge` as its DAI bridge.
function bridgesFile(bridge: BridgeReceipt): BridgesFile {
  const value = {
    schemaVersion: '5',
    deployments: [
      {
        deploymentId: bridge.bridgesFile.deploymentId,
        label: 'v6.0.0',
        chainId: String(bridge.l1ChainId),
        rollupVersion: bridge.rollupVersion,
        teeRegistry: bridge.teeRegistry,
        portalFactory: bridge.portalFactory,
        portalOwner: bridge.portalOwner,
        certManager: hex('3', 40),
        nitroValidator: hex('4', 40),
        pcr0: 'a'.repeat(96),
        enclaveUrl: 'https://enclave.example',
        bridges: [
          {
            key: 'dai',
            bridgeId: bridge.id,
            deployedAtBlock: bridge.deployedAtBlock,
            underlying: bridge.underlying,
            underlyingCodeHash: bridge.underlyingCodeHash,
            portal: bridge.portal,
            portalCodeHash: bridge.portalCodeHash,
            l2Token: bridge.token,
            l2TokenImmutables: bridge.l2TokenImmutables,
            proverSubsidy: bridge.proverSubsidy,
            firstProverProofSubmitter: bridge.firstProverProofSubmitter,
            frozenNotesRefundVerifier: bridge.frozenNotesRefundVerifier,
            frozenDepositsRefundVerifier: bridge.frozenDepositsRefundVerifier,
            unprocessedDepositRefundVerifier: bridge.unprocessedDepositRefundVerifier,
            frozenNotesRefundVkSha256: bridge.frozenNotesRefundVkSha256,
            frozenDepositsRefundVkSha256: bridge.frozenDepositsRefundVkSha256,
            unprocessedDepositRefundVkSha256: bridge.unprocessedDepositRefundVkSha256,
          },
        ],
      },
    ],
  };
  return { url: bridge.bridgesFile.url, sha256: bridge.bridgesFile.sha256, bytes: Buffer.from('{}'), value };
}

test('an app entry names the relay deployment of its fees and their relay funder, beside the channel', () => {
  const f = units();
  const bridge = readBridge(f.store, f.bridge.ref);
  const { requires } = resolveOperator(f.store, f.accountsRef, f.nameCoreRef, f.tableRef, f.channelRef);
  const operator = {
    stage: 'deployed',
    requires,
    operator: owner,
    entry: {
      publicKey: { x: '1', y: '2' },
      l2Address: hex('a', 64),
      url: 'https://rop-v1.example/x',
      forwardingTable: f.tableCandidate().table,
    },
    runtime: { public_url: 'https://rop-v1.example' },
  };
  const refs = {
    bridges: { dai: f.bridge.ref },
    channel: f.channelRef,
    accounts: f.accountsRef,
    nameCore: f.nameCoreRef,
    forwardingTable: f.tableRef,
    operator: f.store.addRecord(operatorUnit, 'rop-v1', operator),
    fees: f.store.addRecord(feesUnit, 'fee-v1', feesCandidate({ fpcBeneficiary: bridge.claimFpc!.beneficiary })),
  };
  const records = resolveRecords(parseRequest('dep-v1', 'oxide-app', refs, 'v6-staging'), f.store, {
    bridgesFile: () => bridgesFile(bridge),
  });
  const at = '2026-12-01T00:00:00.000Z';
  const meta = { gitSha: 'a'.repeat(40), deployedAt: at, updatedAt: at };
  const published = buildEntry(records, { warnings: [] }, meta) as unknown as Json;
  const relay = ['relayLedger', 'relayVault', 'relayExecutor', 'oxideWithdrawer', 'relayFunder'];
  assert.deepEqual(Object.fromEntries(relay.map(name => [name, published[name]])), {
    relayLedger: relaySeed.ledger,
    relayVault: relaySeed.vault.address,
    relayExecutor: relaySeed.executor.address,
    oxideWithdrawer: relaySeed.oxideWithdrawer.address,
    relayFunder: records.fees!.contracts.relayFunderFeePool!.address,
  });
  // A wallet that sweeps through the OperationExecutor reads the channel's contracts.
  assert.equal(published.operationExecutor, records.channel!.executor.address);
  assert.equal(published.l2Broadcaster, records.channel!.broadcaster.address);
  // The app manifest takes no entry that lacks a relay field.
  requireRelayDeployment(published as unknown as AppEntry);
  for (const name of relay) {
    const { [name]: _dropped, ...without } = published;
    assert.throws(
      () => requireRelayDeployment(without as unknown as AppEntry),
      new RegExp(`dep-v1 has no ${name}; compose it with its fees`),
    );
  }
  // The relay deployment comes with the fees, so an app is not composed without them.
  const { fees: _fees, ...unfunded } = refs;
  assert.throws(
    () => parseRequest('dep-v1', 'oxide-app', unfunded, 'v6-staging'),
    /oxide-app takes the row bridges, .* an operator and fees/,
  );
  // Fees that have no relay funder name no relay deployment.
  const withoutRelay = f.store.addRecord(feesUnit, 'fee-v2', feesCandidateWithoutRelay(bridge.claimFpc!.beneficiary));
  const stale = resolveRecords(
    parseRequest('dep-v1', 'oxide-app', { ...refs, fees: withoutRelay }, 'v6-staging'),
    f.store,
    { bridgesFile: () => bridgesFile(bridge) },
  );
  assert.throws(() => buildEntry(stale, { warnings: [] }, meta), /fees fee-v2 have no relay funder/);
});
