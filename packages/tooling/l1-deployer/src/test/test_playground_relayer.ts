import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { resolveDeploymentEnvManifest } from '@obsidion/oxide-relayer/config/deployment_env_manifest.js';

import { sha256 } from '../lib/s3_catalog_store.js';
import {
  loadPlaygroundChannel,
  planPlaygroundAssignment,
  playgroundManifestOrigin,
  retainedStateAction,
  type Assignment,
  type Assignments,
} from '../relayer/playground_assignment.js';
import { playgroundNodeTransport, reconcilePlaygroundRelayer } from '../relayer/playground_reconcile.js';
import { checkRollupInputs } from '../relayer/prepare_relayer.js';

const bucket = 'shared-bucket';
const empty: Assignments = { assignments: {}, anchors: {} };
const eth = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
const aztec = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const response = (bytes: Buffer) => new Response(Uint8Array.from(bytes));

function fixture(
  scope: string,
  portals: number[],
  options: {
    rollup?: string;
    mode?: Assignment['mode'];
    path?: string;
    entry?: Record<string, unknown>;
    channel?: Record<string, unknown>;
    extraDeployment?: boolean;
  } = {},
) {
  const deploymentId = `dep-${scope}`;
  const entry = {
    deploymentId,
    label: 'v6.0.1',
    deploymentType: 'oxide-app',
    chainId: '11155111',
    rollupVersion: options.rollup ?? '42',
    withdrawalProtocol: 'l1-operation',
    l2Broadcaster: aztec(11),
    enclaveUrl: `https://enclave.example/${options.path ?? 'route'}`,
    operationExecutor: eth(10),
    plainWithdrawalExecutor: eth(11),
    proverSubsidy: eth(12),
    bridges: portals.map((portal, i) => ({
      key: i ? 'susds' : 'dai',
      portal: eth(portal),
      token: eth(13 + i),
      underlying: eth(15 + i),
      l2Token: aztec(17 + i),
      fpcFunder: eth(19 + i),
    })),
    ...options.entry,
  };
  const deployments = options.extraDeployment ? [entry, { ...entry, deploymentId: 'dep-plyg-other' }] : [entry];
  const bytes = json({ schemaVersion: '5', deployments });
  const digest = sha256(bytes);
  const key = `manifest/v6/${scope}/revisions/${digest}.json`;
  const url = `${playgroundManifestOrigin}/${key}`;
  const candidate = json({
    scope,
    version: 1,
    deploymentId,
    catalogBucket: bucket,
    wallet: { portal: eth(portals[0]!) },
    channel: { bucket, key, url, sha256: digest, ...options.channel },
  });
  const candidateSha = sha256(candidate);
  const assignment: Assignment = {
    mode: options.mode ?? 'shared',
    rollup: options.rollup ?? '42',
    candidateRef: { sha256: candidateSha, path: `playgrounds/${scope}/publication/candidates/${candidateSha}.json` },
  };
  return { candidate, bytes, url, assignment };
}

function loader(...fixtures: ReturnType<typeof fixture>[]) {
  return (scope: string, assignment: Assignment) => {
    const data = fixtures.find(item => item.assignment.candidateRef.sha256 === assignment.candidateRef.sha256)!;
    return loadPlaygroundChannel(
      scope,
      assignment,
      bucket,
      () => data.candidate,
      async url => {
        assert.equal(url, data.url);
        return response(data.bytes);
      },
    );
  };
}

test('candidate validation rejects corrupt bytes and the wrong private or public namespace', async () => {
  const scope = 'plyg-alpha';
  const data = fixture(scope, [1]);
  const cases = [
    {
      ref: { ...data.assignment.candidateRef, path: data.assignment.candidateRef.path.replace(scope, 'plyg-beta') },
      candidate: data.candidate,
      bytes: data.bytes,
      error: /wrong playground namespace/,
    },
    {
      ref: data.assignment.candidateRef,
      candidate: json({}),
      bytes: data.bytes,
      error: /private candidate digest differs/,
    },
    {
      ref: data.assignment.candidateRef,
      candidate: data.candidate,
      bytes: json({}),
      error: /channel release digest differs/,
    },
  ];
  for (const { ref, candidate, bytes, error } of cases) {
    await assert.rejects(
      loadPlaygroundChannel(
        scope,
        { ...data.assignment, candidateRef: ref },
        bucket,
        () => candidate,
        async () => response(bytes),
      ),
      error,
    );
  }
  for (const [data, error] of [
    [fixture(scope, [1], { channel: { url: 'https://somewhere.example/revision.json' } }), /outside the shared/],
    [fixture(scope, [1], { entry: { deploymentId: 'dep-plyg-beta' } }), /only app dep-plyg-alpha/],
    [fixture(scope, [1], { extraDeployment: true }), /only app dep-plyg-alpha/],
    [fixture(scope, [1], { entry: { chainId: '1' } }), /not compatible with Sepolia/],
    [fixture(scope, [1], { entry: { rollupVersion: '43' } }), /not compatible with Sepolia/],
  ] as const) {
    await assert.rejects(loader(data)(scope, data.assignment), error);
  }
});

test('a shared assignment refuses overlap on a secondary Portal even if its row agrees', async () => {
  const existing = fixture('plyg-alpha', [1, 2]);
  const other = fixture('plyg-beta', [3, 2]);
  const load = loader(existing, other);
  const { next } = await planPlaygroundAssignment(empty, 'plyg-alpha', existing.assignment, load);
  await assert.rejects(
    planPlaygroundAssignment(next, 'plyg-beta', other.assignment, load),
    new RegExp(`Portal ${eth(2)}.*Use Dedicated or a different bridge`),
  );
});

test('rollups stay isolated, add-only keeps the anchor, and the unchanged relayer parses every selected Portal', async () => {
  const existing = fixture('plyg-alpha', [3, 4]);
  const earlier = fixture('plyg-beta', [1, 2]);
  const isolated = fixture('plyg-other', [1, 2], { rollup: '43' });
  const load = loader(existing, earlier, isolated);
  const first = await planPlaygroundAssignment(empty, 'plyg-alpha', existing.assignment, load);
  const second = await planPlaygroundAssignment(first.next, 'plyg-other', isolated.assignment, load);
  const added = await planPlaygroundAssignment(second.next, 'plyg-beta', earlier.assignment, load);
  assert.deepEqual(added.next.anchors, { '42': eth(3), '43': eth(1) });
  assert.deepEqual(added.plan.stop, []);
  assert.deepEqual(added.plan.start, []);
  const worker = added.plan.after[0]!;
  const parsed = await resolveDeploymentEnvManifest({
    deploymentEnvManifestUrl: worker.manifestUrl,
    portal: EthAddress.fromString(worker.anchor),
    fetch: async () => response(added.newFeed),
  });
  assert.equal(parsed.current.label, 'dep-plyg-alpha');
  assert.deepEqual(parsed.unreadable, []);
  assert.deepEqual(parsed.skipped, []);
  assert.deepEqual(
    [parsed.current, ...parsed.historical].map(item => item.publicConfig.portal.toString()).sort(),
    [1, 2, 3, 4].map(eth),
  );
  await assert.rejects(
    planPlaygroundAssignment(added.next, 'plyg-alpha', { ...existing.assignment, rollup: '43' }, load),
    /detach and verify/,
  );
});

test('material changes and removal plan an ordered restart, anchor replacement, or stop if empty', async () => {
  const existing = fixture('plyg-alpha', [3, 4]);
  const changed = fixture('plyg-alpha', [3, 4], { path: 'Route' });
  const other = fixture('plyg-beta', [1]);
  const load = loader(existing, changed, other);
  const first = await planPlaygroundAssignment(empty, 'plyg-alpha', existing.assignment, load);
  const second = await planPlaygroundAssignment(first.next, 'plyg-beta', other.assignment, load);
  const update = await planPlaygroundAssignment(second.next, 'plyg-alpha', changed.assignment, load);
  assert.deepEqual(update.plan.stop, ['shared-42']);
  assert.deepEqual(update.plan.start, ['shared-42']);
  const removed = await planPlaygroundAssignment(update.next, 'plyg-alpha', undefined, load);
  assert.equal(removed.plan.after[0]?.anchor, eth(1));
  assert.deepEqual(removed.plan.stop, ['shared-42']);
  assert.deepEqual(removed.plan.start, ['shared-42']);
  const last = await planPlaygroundAssignment(removed.next, 'plyg-beta', undefined, load);
  assert.deepEqual(last.plan.stop, ['shared-42']);
  assert.deepEqual(last.plan.start, []);
  assert.deepEqual(JSON.parse(last.newFeed.toString()), { schemaVersion: '5', deployments: [] });
  const absent = await planPlaygroundAssignment(last.next, 'plyg-beta', undefined, async () =>
    assert.fail('no-op removal should not read a candidate'),
  );
  assert.equal(absent.plan.noOp, true);
  assert.deepEqual(absent.next, last.next);
});

test('the dedicated switch plan does not authorize activation or assume a retained slot is empty', async () => {
  const scope = 'plyg-alpha';
  const shared = fixture(scope, [3, 1]);
  const first = await planPlaygroundAssignment(empty, scope, shared.assignment, loader(shared));
  const dedicated = { ...shared.assignment, mode: 'dedicated' } as const;
  const { plan } = await planPlaygroundAssignment(first.next, scope, dedicated, loader(shared));
  const before = plan.before[0]!;
  const after = plan.after[0]!;
  assert.equal(before.modes, 'l1-operations');
  assert.equal(after.modes, 'l1-operations,fpc-funding');
  assert.equal(after.manifestUrl, shared.url);
  assert.equal(after.anchor, eth(3));
  assert.deepEqual(plan.stop, ['shared-42']);
  assert.deepEqual(plan.start, ['dedicated-alpha']);
  assert.deepEqual(
    plan.stateChecks.map(check => [check.slot, check.identity.portal]),
    [
      ['dedicated-alpha', eth(3)],
      ['dedicated-alpha', eth(1)],
    ],
  );
  const desired = plan.stateChecks[0]!.identity;
  assert.equal(retainedStateAction(desired, null), 'initialize');
  assert.equal(retainedStateAction(desired, desired), 'reuse');
  for (const saved of [
    { ...desired, chainId: '1' },
    { ...desired, rollupVersion: '43' },
    { ...desired, portal: eth(9) },
    { ...desired, l2Token: aztec(9) },
    { ...desired, broadcaster: aztec(9) },
  ]) {
    assert.equal(retainedStateAction(desired, saved), 'archive');
  }
  assert.throws(() => retainedStateAction(desired, {}), /SQLite chain ID/);
  for (const args of [['fake-request'], ['fake-request', '/fake-executable'], ['fake-request', '--apply']]) {
    await assert.rejects(reconcilePlaygroundRelayer(args), /activation is not available/);
  }
});

test('authenticated playground preflight refuses a different endpoint and rejects redirects', async () => {
  const url = 'https://node.example/';
  const request = playgroundNodeTransport({ url, apiKey: 'fixture-key' }, async (input, init) => {
    assert.equal(input, url);
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('x-api-key'), 'fixture-key');
    return Response.redirect('https://not-the-node.example/', 307);
  });
  await assert.rejects(request('https://not-the-node.example/', {}), /differs from.*node URL/);
  await assert.rejects(request(url, {}), /returned HTTP 307/);
});

test('playground preflight passes the L1 RPC only in the child environment and redacts failures', async t => {
  const rpc = 'https://rpc.example/synthetic-l1-rpc-secret';
  const work = mkdtempSync(path.join(os.tmpdir(), 'playground-rpc-'));
  const pathBefore = process.env.PATH;
  process.env.PATH = `${work}:${pathBefore ?? ''}`;
  t.after(() => {
    rmSync(work, { recursive: true, force: true });
    if (pathBefore === undefined) delete process.env.PATH;
    else process.env.PATH = pathBefore;
  });
  const calls = path.join(work, 'calls');
  const target = {
    name: 'plyg-alpha',
    chain: { chainId: 11155111, registryAddress: eth(10) },
  } as Parameters<typeof checkRollupInputs>[0];
  const node = {
    getNodeInfo: async () => ({
      l1ChainId: 11155111,
      rollupVersion: 42n,
      l1ContractAddresses: { registryAddress: eth(10), rollupAddress: eth(17) },
    }),
  } as unknown as Parameters<typeof checkRollupInputs>[2];
  for (const fail of ['chain-id', 'call']) {
    writeFileSync(calls, '');
    writeFileSync(
      path.join(work, 'cast'),
      `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const rpc = process.env.ETH_RPC_URL;
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({args, hasBinding: rpc === ${JSON.stringify(rpc)}}) + '\\n');
if (args[0] === ${JSON.stringify(fail)}) {
  console.log(rpc);
  console.error(rpc);
  process.exit(1);
}
console.log('11155111');
`,
      { mode: 0o700 },
    );
    await assert.rejects(checkRollupInputs(target, '42', node, [], undefined, rpc), {
      message: `playground L1 RPC ${fail} failed`,
    });
    assert.deepEqual(
      readFileSync(calls, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line)),
      [
        { args: ['chain-id'], hasBinding: true },
        ...(fail === 'call'
          ? [{ args: ['call', eth(10), 'getRollup(uint256)(address)', '42'], hasBinding: true }]
          : []),
      ],
    );
  }
  writeFileSync(calls, '');
  await assert.rejects(checkRollupInputs(target, '42', node, [], undefined, `${rpc}\0canary`), {
    message: 'playground L1 RPC chain-id failed',
  });
  assert.equal(readFileSync(calls, 'utf8'), '');
});

test('protected node request, malformed JSON and RPC errors do not reveal response data', async () => {
  const url = 'https://node.example/';
  const secret = 'synthetic-node-key';
  const cases = [
    {
      request: async () => {
        throw new Error(secret);
      },
      message: 'protected relayer node request failed',
    },
    {
      request: async () => new Response(`not JSON: ${secret}`),
      message: 'protected relayer node returned invalid JSON',
    },
    {
      request: async () => Response.json([{ error: { message: secret } }]),
      message: 'protected relayer node returned an RPC error',
    },
    {
      request: async () => Response.json([{ jsonrpc: '2.0', id: secret, result: secret }]),
      message: 'protected relayer node returned an invalid RPC reply',
    },
  ];
  for (const { request, message } of cases) {
    await assert.rejects(playgroundNodeTransport({ url, apiKey: secret }, request)(url, {}), { message });
  }
});
