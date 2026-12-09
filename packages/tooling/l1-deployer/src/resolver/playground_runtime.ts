import { type Address, createPublicClient, http, parseAbi } from 'viem';
import { namehash } from 'viem/ens';

import { aws, playgroundFoundation } from '../lib/aws_param_helpers.js';
import { parseJson, record, requireValue, stringField } from '../lib/commands.js';
import { l1Rpc } from '../lib/l2.js';
import type { playgroundPeriphery } from '../lib/periphery_context.js';
import { nameCoreTableRows } from '../names/name_core.js';
import { readCcipProof } from './ccip_proof.js';
import { checkOperatorRuntime } from './check_operator_runtime.js';
import { operatorGatewayUrl, readOperatorEntry, resolveOperator } from './operator.js';

export type PlaygroundContext = NonNullable<ReturnType<typeof playgroundPeriphery>>;
type Json = Record<string, unknown>;
const bucketPattern = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const nonzeroAddress = /^0x(?!0{40}$)[a-fA-F0-9]{40}$/;
const probeAbi = parseAbi([
  'struct K1Point { uint256 x; uint256 y; }',
  'struct UserRecord { bytes32 l2Address; uint256 rollupVersion; K1Point publicKey; address resolverOperator; }',
  'function ownerOf(bytes32 nameHash) view returns (address)',
  'function getUserRecord(address user) view returns (UserRecord)',
]);

function items(value: unknown, name: string): Json[] {
  requireValue(Array.isArray(value), `${name} is not an array`);
  return value.map(item => record(item, name));
}

function parameter(context: PlaygroundContext, name: string): string {
  return aws<{ Parameter: { Value: string } }>(context.destination.scope, [
    'ssm',
    'get-parameter',
    '--name',
    name,
  ]).Parameter.Value;
}

function tokens(value: unknown): string[] {
  requireValue(Array.isArray(value) && value.length > 0, 'resolver requires deposit tokens');
  const pins = value
    .map(item => stringField(item, 'resolver deposit token', nonzeroAddress).toLowerCase())
    .sort();
  requireValue(new Set(pins).size === pins.length, 'resolver has duplicate deposit tokens');
  return pins;
}

export function playgroundResolverRuntime(context: PlaygroundContext) {
  const { scope, ssmPrefix, resolverDomain, region, accountId } = context.destination;
  const name = `obsidion-${scope}-resolver-service`;
  const runtime = record(
    parseJson(
      parameter(context, `${ssmPrefix}/facts/services/resolver-service/runtime`),
      'resolver runtime fact',
    ),
    'resolver runtime fact',
  );
  const cluster = `arn:aws:ecs:${region}:${accountId}:cluster/obsidion-plyg-cluster`;
  const taskDefinition = stringField(runtime.task_definition_arn, 'resolver task definition');
  const prefix = `arn:aws:ecs:${region}:${accountId}:task-definition/${name}:`;
  const publicUrl = `https://${resolverDomain}`;
  requireValue(
    runtime.operator_id === scope &&
      runtime.public_url === publicUrl &&
      runtime.service_name === name &&
      runtime.cluster_arn === cluster &&
      taskDefinition.startsWith(prefix) &&
      /^[1-9]\d*$/.test(taskDefinition.slice(prefix.length)),
    'resolver runtime is outside this playground',
  );
  return {
    operator_id: scope,
    public_url: publicUrl,
    service_name: name,
    cluster_arn: cluster,
    task_definition_arn: taskDefinition,
    image_digest: stringField(runtime.image_digest, 'resolver image digest', /^sha256:[a-f0-9]{64}$/),
    source_commit: stringField(runtime.source_commit, 'resolver source commit', /^[a-f0-9]{40}$/),
    operator_address: stringField(
      runtime.operator_address,
      'resolver operator',
      nonzeroAddress,
    ).toLowerCase() as Address,
    name_registry_address: stringField(
      runtime.name_registry_address,
      'resolver name registry',
      nonzeroAddress,
    ).toLowerCase(),
    resolver_address: stringField(
      runtime.resolver_address,
      'resolver address',
      nonzeroAddress,
    ).toLowerCase() as Address,
    deposit_token_addresses: tokens(runtime.deposit_token_addresses),
  };
}

export function playgroundPublicationOrigins(
  context: PlaygroundContext,
  operations = {
    playgroundFoundation,
    parameter,
    bucketVersion: (scope: string, bucket: string, accountId: string) =>
      aws(scope, [
        's3api',
        'get-bucket-versioning',
        '--bucket',
        bucket,
        '--expected-bucket-owner',
        accountId,
      ]),
  },
) {
  const { scope, ssmPrefix, cdnDomain, region, accountId } = context.destination;
  const foundation = operations.playgroundFoundation(scope);
  const appBucket = stringField(
    operations.parameter(context, `${ssmPrefix}/facts/config-service/bucket`),
    'playground config bucket',
    bucketPattern,
  );
  const catalogBucket = stringField(foundation.catalog_bucket, 'playground catalog bucket', bucketPattern);
  const channelBucket = stringField(foundation.manifest_bucket, 'playground manifest bucket', bucketPattern);
  const sharedBucket = `obsidion-plyg-manifest-${accountId}`;
  requireValue(
    appBucket === `obsidion-${scope}-config-service`,
    'app revisions require this playground’s config bucket',
  );
  requireValue(
    catalogBucket === sharedBucket && channelBucket === sharedBucket,
    'catalog and channel revisions require the shared playground manifest bucket',
  );
  requireValue(
    operations.bucketVersion(scope, sharedBucket, accountId).Status === 'Enabled',
    'the shared playground manifest bucket must be versioned',
  );
  const channelOrigin = stringField(foundation.manifest_origin, 'playground manifest origin');
  requireValue(channelOrigin === 'https://cdn.plyg.zk.money', 'invalid shared playground manifest origin');
  const imageRepository = stringField(foundation.ecr_url, 'playground image repository');
  requireValue(
    imageRepository === `${accountId}.dkr.ecr.${region}.amazonaws.com/obsidion-plyg`,
    'invalid shared playground image repository',
  );
  return {
    appBucket,
    appOrigin: `https://${cdnDomain}`,
    catalogBucket,
    channelBucket,
    channelOrigin,
    imageRepository,
  };
}

type Runtime = ReturnType<typeof playgroundResolverRuntime>;

export function readServingResolver(
  runtime: Runtime,
  imageRepository: string,
  query: (args: string[]) => Json = args => aws(runtime.operator_id, args),
) {
  const registry = imageRepository.split('.dkr.ecr.')[0]!;
  const repository = imageRepository.split('/')[1]!;
  const imageTag = `resolver-service-${runtime.source_commit}`;
  const images = query([
    'ecr',
    'describe-images',
    '--registry-id',
    registry,
    '--repository-name',
    repository,
    '--image-ids',
    `imageTag=${imageTag}`,
  ]);
  const [tagged, ...extraImages] = items(images.imageDetails, 'ECR resolver images');
  requireValue(
    tagged &&
      !extraImages.length &&
      tagged.registryId === registry &&
      tagged.repositoryName === repository &&
      Array.isArray(tagged.imageTags) &&
      tagged.imageTags.includes(imageTag) &&
      tagged.imageDigest === runtime.image_digest,
    'resolver release tag does not point to the intended image digest',
  );
  const ecs = (args: string[]) => query(['ecs', ...args]);
  const cluster = ['--cluster', runtime.cluster_arn];
  const service = ecs(['describe-services', ...cluster, '--services', runtime.service_name]);
  const [active, ...others] = items(service.services, 'ECS services');
  const serviceArn = `${runtime.cluster_arn.replace(':cluster/', ':service/')}/${runtime.service_name}`;
  requireValue(
    active &&
      !others.length &&
      items(service.failures, 'ECS service failures').length === 0 &&
      active.serviceArn === serviceArn &&
      active.clusterArn === runtime.cluster_arn &&
      active.status === 'ACTIVE' &&
      active.taskDefinition === runtime.task_definition_arn &&
      active.desiredCount === 1 &&
      active.runningCount === 1 &&
      active.pendingCount === 0,
    'resolver service is not serving the pinned task revision',
  );
  const [deployment, ...older] = items(active.deployments, 'ECS deployments');
  requireValue(
    deployment &&
      !older.length &&
      deployment.status === 'PRIMARY' &&
      deployment.rolloutState === 'COMPLETED' &&
      deployment.taskDefinition === runtime.task_definition_arn &&
      deployment.runningCount === 1,
    'resolver service rollout is not complete at the pinned revision',
  );
  const listing = ecs([
    'list-tasks',
    ...cluster,
    '--service-name',
    runtime.service_name,
    '--desired-status',
    'RUNNING',
  ]);
  requireValue(
    Array.isArray(listing.taskArns) && listing.taskArns.length === 1 && !listing.nextToken,
    'resolver service does not have exactly one serving task',
  );
  const taskArn = stringField(listing.taskArns[0], 'ECS resolver task ARN');
  const described = ecs(['describe-tasks', ...cluster, '--tasks', taskArn]);
  const [task, ...moreTasks] = items(described.tasks, 'ECS tasks');
  requireValue(
    task &&
      !moreTasks.length &&
      items(described.failures, 'ECS task failures').length === 0 &&
      task.taskArn === taskArn &&
      task.clusterArn === runtime.cluster_arn &&
      task.group === `service:${runtime.service_name}` &&
      task.taskDefinitionArn === runtime.task_definition_arn &&
      task.desiredStatus === 'RUNNING' &&
      task.lastStatus === 'RUNNING',
    'resolver task is not running the pinned revision',
  );
  const [container, ...sidecars] = items(task.containers, 'ECS task containers');
  const image = `${imageRepository}@${runtime.image_digest}`;
  requireValue(
    container &&
      !sidecars.length &&
      container.name === 'resolver-service' &&
      container.lastStatus === 'RUNNING' &&
      container.image === image &&
      container.imageDigest === runtime.image_digest,
    'running resolver image differs from pinned digest',
  );
  const definition = record(
    ecs(['describe-task-definition', '--task-definition', runtime.task_definition_arn]).taskDefinition,
    'ECS task definition',
  );
  const [spec, ...otherSpecs] = items(definition.containerDefinitions, 'ECS container definitions');
  requireValue(
    definition.taskDefinitionArn === runtime.task_definition_arn &&
      spec &&
      !otherSpecs.length &&
      spec.name === 'resolver-service' &&
      spec.image === image,
    'resolver task definition differs from the pinned image',
  );
  const settings = Object.fromEntries(
    items(spec.environment, 'ECS resolver settings').map(item => [item.name, item.value] as const),
  );
  requireValue(
    settings.OXIDE_RESOLVER_OPERATOR_ID === runtime.operator_id &&
      String(settings.OXIDE_RESOLVER_NAME_REGISTRY_ADDRESS).toLowerCase() === runtime.name_registry_address &&
      String(settings.OXIDE_RESOLVER_ADDRESS).toLowerCase() === runtime.resolver_address &&
      JSON.stringify(tokens(String(settings.OXIDE_RESOLVER_DEPOSIT_TOKENS).split(','))) ===
        JSON.stringify(runtime.deposit_token_addresses),
    'resolver task definition serves other contracts or tokens',
  );
  return { serviceArn, deploymentId: stringField(deployment.id, 'ECS deployment ID'), taskArn, image };
}

export async function verifyPlaygroundResolver(
  context: PlaygroundContext,
  resolved: ReturnType<typeof resolveOperator>,
  imageRepository: string,
  probeName: string,
) {
  const { scope } = context.destination;
  const { accounts, nameCore, forwardingTable } = resolved;
  const runtime = playgroundResolverRuntime(context);
  requireValue(
    runtime.name_registry_address === accounts.contracts.nameRegistry.toLowerCase() &&
      runtime.resolver_address === nameCore.contracts.resolver.toLowerCase() &&
      JSON.stringify(runtime.deposit_token_addresses) ===
        JSON.stringify(tokens(Object.values(nameCoreTableRows(nameCore)).map(row => row.token))),
    'intended resolver runtime differs from the prepared name contracts or deposit tokens',
  );
  const serving = readServingResolver(runtime, imageRepository);
  await checkOperatorRuntime(runtime, 'live', 'error');
  const client = createPublicClient({ transport: http(l1Rpc(scope)), ccipRead: false });
  const metadata = accounts.contracts.accountMetadataRegistry.toLowerCase() as Address;
  const entry = await readPlaygroundRegistration(
    context,
    runtime,
    {
      metadata,
      nameRegistry: accounts.contracts.nameRegistry,
      resolver: nameCore.contracts.resolver,
      table: forwardingTable.table,
    },
    client,
  );
  const owner = await client.readContract({
    address: runtime.name_registry_address as Address,
    abi: probeAbi,
    functionName: 'ownerOf',
    args: [namehash(probeName)],
  });
  const record = await client.readContract({
    address: metadata,
    abi: probeAbi,
    functionName: 'getUserRecord',
    args: [owner],
  });
  requireValue(
    record.resolverOperator.toLowerCase() === runtime.operator_address,
    'probe name is not registered to this resolver operator',
  );
  const proof = await readCcipProof(client, runtime.resolver_address, probeName, {
    gatewayTemplate: entry.url,
  });
  requireValue(
    JSON.stringify(runtime) === JSON.stringify(playgroundResolverRuntime(context)) &&
      JSON.stringify(serving) === JSON.stringify(readServingResolver(runtime, imageRepository)),
    'resolver runtime or serving task changed during proof verification',
  );
  return { runtime, serving, entry, proof: { name: probeName, owner, ...proof } };
}

export async function readPlaygroundRegistration(
  context: PlaygroundContext,
  runtime: Runtime,
  pins: { metadata: string; nameRegistry: string; resolver: string; table: string },
  client = createPublicClient({ transport: http(l1Rpc(context.destination.scope)), ccipRead: false }),
) {
  requireValue(
    (await client.getChainId()) === context.source.chain.chainId,
    'resolver registration is not on Sepolia',
  );
  requireValue(
    runtime.name_registry_address === pins.nameRegistry.toLowerCase() &&
      runtime.resolver_address === pins.resolver.toLowerCase(),
    'resolver registration refers to other name contracts',
  );
  const entry = await readOperatorEntry(
    client,
    pins.metadata.toLowerCase() as Address,
    runtime.operator_address,
  );
  requireValue(
    entry.url === operatorGatewayUrl(runtime.public_url) &&
      entry.forwardingTable === pins.table.toLowerCase() &&
      BigInt(entry.l2Address) !== 0n &&
      BigInt(entry.publicKey.x) !== 0n &&
      BigInt(entry.publicKey.y) !== 0n,
    'registered operator URL, table or keys do not match this playground',
  );
  return entry;
}
