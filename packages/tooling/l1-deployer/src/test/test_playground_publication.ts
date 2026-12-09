import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Address,
  type PublicClient,
  encodeAbiParameters,
  encodeErrorResult,
  parseAbi,
  parseAbiParameters,
  toFunctionSelector,
} from 'viem';

import type { AppEntry } from '../composer/compose_deployment.js';
import {
  playgroundReleaseTimestamp,
  publishPlaygroundCandidate,
} from '../composer/playground_publication.js';
import { sha256 } from '../lib/s3_catalog_store.js';
import { readCcipProof } from '../resolver/ccip_proof.js';
import { planOperatorRegistration } from '../resolver/operator_registration.js';
import {
  type PlaygroundContext,
  playgroundPublicationOrigins,
  readServingResolver,
} from '../resolver/playground_runtime.js';

const addr = (digit: string) => `0x${digit.repeat(40)}` as Address;
const scope = 'plyg-migr-a';
const portal = addr('1');
const factory = addr('2');
const sipa = addr('3');
const context = {
  destination: {
    scope,
    region: 'eu-west-2',
    accountId: '123456789012',
    cdnDomain: 'cdn.migr-a.plyg.zk.money',
  },
  source: { primaryPortal: portal },
} as PlaygroundContext;
const origins = {
  appBucket: `obsidion-${scope}-config-service`,
  appOrigin: 'https://cdn.migr-a.plyg.zk.money',
  catalogBucket: 'obsidion-plyg-manifest-123456789012',
  channelBucket: 'obsidion-plyg-manifest-123456789012',
  channelOrigin: 'https://cdn.plyg.zk.money',
  imageRepository: '123456789012.dkr.ecr.eu-west-2.amazonaws.com/obsidion-plyg',
};

test('candidate publication stores only immutable revisions and scoped catalog evidence', async () => {
  const deploymentId = `dep-${scope}`;
  const fpcBeneficiary = `0x${'a'.repeat(64)}`;
  const blockHash = `0x${'b'.repeat(64)}`;
  const proof = { blockNumber: '42', blockHash, transactionHash: blockHash, codeHash: blockHash };
  const readBlock = async () => ({ hash: blockHash, timestamp: 1_800_000_000n });
  const deployedAt = await playgroundReleaseTimestamp(proof, readBlock);
  const entry = {
    deploymentId,
    deploymentType: 'oxide-app',
    warnings: ['operational note'],
    accountFactory: factory,
    deployedAt,
    updatedAt: deployedAt,
    bridges: [{ key: 'dai', portal, fpcBeneficiary, fpcBeneficiarySalt: `0x${'b'.repeat(64)}` }],
    fees: { fpcBeneficiary },
  } as AppEntry;
  const files = new Map<string, Buffer>();
  const legacyKeys = [
    `${origins.appBucket}/manifest/v6/${scope}/apps/current.json`,
    `${origins.appBucket}/profiles/v6/current.json`,
    `${origins.channelBucket}/manifest/v6/${scope}/releases.json`,
    `${origins.channelBucket}/manifest/v6/shared/releases.json`,
  ];
  for (const key of legacyKeys) files.set(key, Buffer.from('old release'));
  const catalog = (directory: string, value: unknown) => ({ directory, value: { value } });
  const args = [
    context,
    origins,
    entry,
    catalog('deployments/operators/rop-plyg-migr-a', 'operator'),
    catalog('deployments/entries/dep-plyg-migr-a', 'entry'),
    { probe: 'private' },
  ] as const;
  const operations = {
    writePublicRevision(bucket: string, prefix: string, _region: string, bytes: Buffer) {
      const key = `${prefix}/revisions/${sha256(bytes)}.json`;
      files.set(`${bucket}/${key}`, bytes);
      return key;
    },
    publishCatalogJson(bucket: string, environment: string, directory: string, value: unknown) {
      const bytes = Buffer.from(JSON.stringify(value));
      const digest = sha256(bytes);
      const path = `playgrounds/${environment}/${directory}/${digest}.json`;
      files.set(`${bucket}/${path}`, bytes);
      return { path, sha256: digest };
    },
    async fetch(url: string | URL | Request) {
      const { origin, pathname } = new URL(String(url));
      const bucket = origin === origins.appOrigin ? origins.appBucket : origins.channelBucket;
      const bytes = files.get(`${bucket}${pathname}`);
      return bytes ? new Response(Uint8Array.from(bytes)) : new Response(null, { status: 404 });
    },
  };
  const { candidate, candidateRef } = await publishPlaygroundCandidate(...args, operations);
  const app = files.get(`${candidate.app.bucket}/${candidate.app.key}`)!;
  assert.deepEqual(JSON.parse(app.toString()), {
    schemaVersion: '5',
    deployments: [
      {
        deploymentId,
        deploymentType: 'oxide-app',
        accountFactory: factory,
        deployedAt,
        updatedAt: deployedAt,
        bridges: entry.bridges,
        fees: entry.fees,
        label: 'v6.0.0',
        revisions: [],
      },
    ],
  });
  assert.deepEqual(files.get(`${candidate.channel.bucket}/${candidate.channel.key}`), app);
  assert.deepEqual(candidate.wallet, {
    scope,
    portal,
    accountFactory: factory,
    sha256: sha256(app),
    manifestUrl: candidate.app.url,
  });
  assert.match(candidateRef.path, /^playgrounds\/plyg-migr-a\/publication\/candidates\/[a-f0-9]{64}\.json$/);
  assert.deepEqual(JSON.parse(files.get(`${origins.catalogBucket}/${candidate.evidence.path}`)!.toString()), {
    probe: 'private',
  });
  assert.equal(files.size, legacyKeys.length + 6);
  for (const key of legacyKeys) assert.equal(files.get(key)?.toString(), 'old release', key);
  const retryAt = await playgroundReleaseTimestamp(proof, readBlock);
  const retry = await publishPlaygroundCandidate(
    context,
    origins,
    { ...entry, deployedAt: retryAt, updatedAt: retryAt },
    args[3],
    args[4],
    { probe: 'fresh proof' },
    operations,
  );
  assert.deepEqual(retry.candidate.app, candidate.app);
  assert.deepEqual(retry.candidate.channel, candidate.channel);
  assert.notEqual(retry.candidate.evidence.sha256, candidate.evidence.sha256);
  await assert.rejects(
    playgroundReleaseTimestamp(proof, async () => ({
      hash: `0x${'c'.repeat(64)}`,
      timestamp: 1_800_000_000n,
    })),
    /no longer canonical/,
  );

  await assert.rejects(
    publishPlaygroundCandidate(
      context,
      origins,
      {
        ...entry,
        bridges: [...entry.bridges, { ...entry.bridges[0]!, key: 'susds' }],
      },
      args[3],
      args[4],
      args[5],
      operations,
    ),
    /selected DAI Portal exactly once/,
  );
  await assert.rejects(
    publishPlaygroundCandidate(...args, {
      ...operations,
      fetch: async () => new Response('not the published release'),
      publishCatalogJson: () => assert.fail('unverified CDN bytes must not produce a catalog candidate'),
    }),
    /CDN readback differs/,
  );
});

test('the publication shares only the account’s versioned playground catalog bucket', () => {
  for (const [catalog, channel, version, passed] of [
    [origins.catalogBucket, origins.channelBucket, 'Enabled', true],
    ['another-catalog', origins.channelBucket, 'Enabled', false],
    [origins.catalogBucket, 'another-manifest', 'Enabled', false],
    [origins.catalogBucket, origins.channelBucket, 'Suspended', false],
  ] as const) {
    const load = () =>
      playgroundPublicationOrigins(context, {
        playgroundFoundation: () => ({
          catalog_bucket: catalog,
          manifest_bucket: channel,
          manifest_origin: origins.channelOrigin,
          ecr_url: origins.imageRepository,
        }),
        parameter: () => origins.appBucket,
        bucketVersion: () => ({ Status: version }),
      });
    if (passed) assert.deepEqual(load(), origins);
    else assert.throws(load, /shared playground manifest bucket/);
  }
});

test('playground operator registration is create-or-repeat, not a migration', () => {
  const target = {
    url: 'https://resolver-migr-a.plyg.zk.money/{sender}/{data}.json',
    publicKey: { x: '1', y: '2' },
    l2Address: `0x${'3'.repeat(64)}`,
    forwardingTable: addr('4'),
  };
  assert.equal(planOperatorRegistration(undefined, target, 'playground'), 'create');
  assert.equal(planOperatorRegistration({ ...target }, target, 'playground'), 'unchanged');
  for (const changes of [
    { url: 'https://other.plyg.zk.money/{sender}/{data}.json' },
    { publicKey: { x: '9', y: '2' } },
    { l2Address: `0x${'8'.repeat(64)}` },
    { forwardingTable: addr('8') },
  ]) {
    const live = { ...target, ...changes };
    assert.throws(() => planOperatorRegistration(live, target, 'playground'), /already registered/);
    assert.equal(planOperatorRegistration(live, target, 'permanent'), 'replace');
  }
});

test('CCIP probe accepts only this gateway’s proof and the same nonzero SIPA from eth_call', async () => {
  const abi = parseAbi([
    'error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)',
  ]);
  const gatewayTemplate = 'https://resolver-migr-a.plyg.zk.money/{sender}/{data}.json';
  const resolver = addr('4');
  const callback = toFunctionSelector('resolveWithProof(bytes,bytes)');
  const proof = encodeAbiParameters(parseAbiParameters('bytes,bytes32[],address'), ['0xbeef', [], sipa]);
  const fetcher: typeof fetch = async url => {
    assert.equal(url, `https://resolver-migr-a.plyg.zk.money/${resolver}/0xab.json`);
    return Response.json({ data: proof });
  };
  for (const [template, result, rejected] of [
    [gatewayTemplate, sipa, undefined],
    ['https://resolver-other.plyg.zk.money/{sender}/{data}.json', sipa, /did not select this gateway/],
    [gatewayTemplate, addr('8'), /does not match the gateway proof/],
    [gatewayTemplate, addr('0'), /does not match the gateway proof/],
  ] as const) {
    const client = {
      request: async () => {
        throw { data: encodeErrorResult({ abi, args: [resolver, [template], '0xab', callback, '0xcd'] }) };
      },
      readContract: async () => encodeAbiParameters(parseAbiParameters('address'), [result]),
    } as Pick<PublicClient, 'request' | 'readContract'>;
    const observed = readCcipProof(client, resolver, 'probe.oxide.eth', { gatewayTemplate, fetcher });
    if (rejected) await assert.rejects(observed, rejected);
    else assert.equal((await observed).sipa, sipa);
  }
});

test('ECS proof requires the running container digest and completed exact service deployment', () => {
  const service = `obsidion-${scope}-resolver-service`;
  const arn = 'arn:aws:ecs:eu-west-2:123456789012';
  const cluster = `${arn}:cluster/obsidion-plyg-cluster`;
  const taskDefinition = `${arn}:task-definition/${service}:4`;
  const taskArn = `${arn}:task/obsidion-plyg-cluster/abc`;
  const digest = `sha256:${'af'.repeat(32)}`;
  const image = `${origins.imageRepository}@${digest}`;
  const runtime = {
    operator_id: scope,
    public_url: 'https://resolver-migr-a.plyg.zk.money',
    operator_address: addr('4'),
    service_name: service,
    cluster_arn: cluster,
    task_definition_arn: taskDefinition,
    image_digest: digest,
    source_commit: 'a'.repeat(40),
    name_registry_address: addr('5'),
    resolver_address: addr('6'),
    deposit_token_addresses: [addr('7')],
  };
  function describe(revision: string, imageDigest: string, rolloutState: string, taggedDigest = digest) {
    return (args: string[]) => {
      switch (args[1]) {
        case 'describe-images':
          return {
            imageDetails: [
              {
                registryId: '123456789012',
                repositoryName: 'obsidion-plyg',
                imageDigest: taggedDigest,
                imageTags: [`resolver-service-${'a'.repeat(40)}`],
              },
            ],
          };
        case 'describe-services':
          return {
            failures: [],
            services: [
              {
                serviceArn: `${arn}:service/obsidion-plyg-cluster/${service}`,
                clusterArn: cluster,
                status: 'ACTIVE',
                runningCount: 1,
                pendingCount: 0,
                desiredCount: 1,
                taskDefinition,
                deployments: [
                  { id: 'ecs-svc/42', status: 'PRIMARY', rolloutState, taskDefinition, runningCount: 1 },
                ],
              },
            ],
          };
        case 'list-tasks':
          return { taskArns: [taskArn] };
        case 'describe-tasks':
          return {
            failures: [],
            tasks: [
              {
                taskArn,
                clusterArn: cluster,
                group: `service:${service}`,
                lastStatus: 'RUNNING',
                desiredStatus: 'RUNNING',
                taskDefinitionArn: revision,
                containers: [{ name: 'resolver-service', image, imageDigest, lastStatus: 'RUNNING' }],
              },
            ],
          };
        case 'describe-task-definition':
          return {
            taskDefinition: {
              taskDefinitionArn: taskDefinition,
              containerDefinitions: [
                {
                  name: 'resolver-service',
                  image,
                  environment: [
                    { name: 'OXIDE_RESOLVER_OPERATOR_ID', value: scope },
                    { name: 'OXIDE_RESOLVER_NAME_REGISTRY_ADDRESS', value: addr('5') },
                    { name: 'OXIDE_RESOLVER_ADDRESS', value: addr('6') },
                    { name: 'OXIDE_RESOLVER_DEPOSIT_TOKENS', value: addr('7') },
                  ],
                },
              ],
            },
          };
        default:
          throw new Error(`unexpected ECS call ${args[0]}`);
      }
    };
  }
  const serving = readServingResolver(
    runtime,
    origins.imageRepository,
    describe(taskDefinition, digest, 'COMPLETED'),
  );
  assert.equal(serving.taskArn, taskArn);
  assert.throws(
    () =>
      readServingResolver(
        runtime,
        origins.imageRepository,
        describe(taskDefinition, digest, 'COMPLETED', `sha256:${'be'.repeat(32)}`),
      ),
    /release tag does not point/,
  );
  for (const [revision, actualDigest, rollout, error] of [
    [`${arn}:task-definition/${service}:3`, digest, 'COMPLETED', /running the pinned revision/],
    [taskDefinition, `sha256:${'be'.repeat(32)}`, 'COMPLETED', /image differs from pinned digest/],
    [taskDefinition, digest, 'IN_PROGRESS', /rollout is not complete/],
  ] as const) {
    assert.throws(
      () => readServingResolver(runtime, origins.imageRepository, describe(revision, actualDigest, rollout)),
      error,
    );
  }
});
