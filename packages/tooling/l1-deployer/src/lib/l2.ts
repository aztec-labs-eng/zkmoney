import { appendFileSync, readFileSync } from 'node:fs';

import { awsOrMissing, checkAccount, checkRollupVersion, parameterPath, resolve } from './aws_param_helpers.js';
import { deploymentAztecNode, protectedDeploymentAztecNode } from './aztec_node.js';
import { address, parseJson, record, requireValue, run, stringField } from './commands.js';
import { type L2Identity, deployEnvironment, rollupVersionPattern } from './environment.js';
import { playgroundPeriphery } from './periphery_context.js';
import { fetchCatalogJson, parseCatalogRef } from './s3_catalog_store.js';

export type RegistryL2 = L2Identity & { inbox: string; outbox: string };

export function l1Rpc(environment = process.env.TARGET_ENVIRONMENT): string {
  return playgroundPeriphery(environment)?.source.l1RpcUrl ??
    stringField(process.env.ETH_RPC_URL || process.env.L1_RPC_URL, 'ETH_RPC_URL or L1_RPC_URL');
}

// The rollup the Aztec Registry knows for a version, and its Inbox and Outbox, read from L1.
export function registryL2(registry: string, rollupVersion: string, rpc = l1Rpc()): RegistryL2 {
  return readRegistryL2(registry, rollupVersion, args => run('cast', [...args, '--rpc-url', rpc]).stdout.trim());
}

export function readRegistryL2(registry: string, rollupVersion: string, cast: (args: string[]) => string): RegistryL2 {
  stringField(rollupVersion, 'rollup version', rollupVersionPattern);
  const call = (at: string, signature: string, args: string[] = []) =>
    stringField(cast(['call', at, signature, ...args]), signature, address);
  const rollup = call(registry, 'getRollup(uint256)(address)', [rollupVersion]);
  requireValue(!/^0x0{40}$/.test(rollup), `the Aztec Registry knows no rollup version ${rollupVersion}`);
  return {
    rollupVersion,
    rollup,
    inbox: call(rollup, 'getInbox()(address)'),
    outbox: call(rollup, 'getOutbox()(address)'),
  };
}

function approvedDeployNode() {
  const path = 'PLAYGROUND_DEPLOY_AZTEC_NODE';
  const config = stringField(process.env.PLAYGROUND_DEPLOY_AZTEC_NODE, `${path} protected deploy configuration`, /\S/);
  const { url: configuredUrl, apiKey: configuredKey } = record(parseJson(config, path), path);
  const url = new URL(stringField(configuredUrl, `${path}.url`, /\S/));
  const apiKey = configuredKey === undefined ? undefined : stringField(configuredKey, `${path}.apiKey`, /\S/).trim();
  requireValue(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash,
    'approved deploy Aztec node URL must be HTTPS without credentials, query or fragment');
  return protectedDeploymentAztecNode(url.href, apiKey);
}

export function l2Node(environment = process.env.TARGET_ENVIRONMENT) {
  const playground = playgroundPeriphery(environment);
  if (playground) {
    return approvedDeployNode();
  }
  return deploymentAztecNode(stringField(process.env.AZTEC_NODE_URL, 'AZTEC_NODE_URL'));
}

export async function requirePlaygroundNodeL2(environment: string, l2: L2Identity, node = l2Node(environment)) {
  const playground = playgroundPeriphery(environment);
  requireValue(playground, 'expected a playground periphery context');
  const info = await node.getNodeInfo();
  requireValue(
    info.l1ChainId === playground.source.chain.chainId &&
      String(info.rollupVersion) === l2.rollupVersion &&
      info.l1ContractAddresses.registryAddress.toString().toLowerCase() === playground.source.chain.registryAddress.toLowerCase() &&
      info.l1ContractAddresses.rollupAddress.toString().toLowerCase() === l2.rollup.toLowerCase(),
    'approved deploy Aztec node does not serve the source Registry rollup on Sepolia',
  );
}

// The SSM parameter that holds the Aztec node URL for one L2: its own value when one is set, else the environment's.
export function aztecNodeUrlParameter(environment: string, rollupVersion: string): string {
  const own = parameterPath(environment, undefined, 'L2_AZTEC_NODE_URL', checkRollupVersion(rollupVersion));
  return awsOrMissing(environment, ['ssm', 'get-parameter', '--name', own])
    ? own
    : parameterPath(environment, undefined, 'AZTEC_NODE_URL');
}

// The L2 a unit revision serves: its own rollup version (bridge, bridge factory, channel), or that of the bridge or
// bridge factory it requires.
export function revisionRollupVersion(bucket: string, environment: string, value: unknown, depth = 0): string {
  const ref = parseCatalogRef(value, environment, 'deployments/');
  const unit = record(fetchCatalogJson(bucket, ref), ref.path);
  if (typeof unit.rollupVersion === 'string') return stringField(unit.rollupVersion, 'rollup version', rollupVersionPattern);
  const requires = record(unit.requires ?? {}, 'requires');
  const upstream = record(requires.bridge ?? requires.bridgeFactory ?? {}, 'requires.bridge');
  requireValue(depth === 0 && upstream.ref, `${ref.path} names no L2, no bridge and no bridge factory`);
  return revisionRollupVersion(bucket, environment, upstream.ref, depth + 1);
}

// select_l2 [--github-env] {--rollup-version VERSION | BUCKET REVISION_REF}: checks the node's L2 and exports its
// ROLLUP_VERSION. Permanent targets also export their Aztec node URL.
export async function selectL2(args: string[]): Promise<void> {
  const githubEnv = args[0] === '--github-env';
  const rest = githubEnv ? args.slice(1) : args;
  requireValue(
    rest.length === 2 && (rest[0] === '--rollup-version' || !rest[0]!.startsWith('--')),
    'usage: select_l2 [--github-env] {--rollup-version VERSION | BUCKET REVISION_REF}',
  );
  const environment = deployEnvironment();
  const playground = playgroundPeriphery(environment.name);
  const rollupVersion =
    rest[0] === '--rollup-version'
      ? stringField(rest[1], 'rollup version', rollupVersionPattern)
      : revisionRollupVersion(rest[0]!, environment.name, parseJson(readFileSync(rest[1]!), rest[1]!));
  const lines = [`ROLLUP_VERSION=${rollupVersion}`];
  let diagnostic = `ROLLUP_VERSION: ${rollupVersion}`;
  if (playground) {
    const { source } = playground;
    requireValue(rollupVersion === source.rollupVersion, 'requested L2 does not match the pinned playground source');
    const l2 = registryL2(source.chain.registryAddress, rollupVersion, source.l1RpcUrl);
    await requirePlaygroundNodeL2(environment.name, l2);
  } else {
    checkAccount(environment.name);
    const url = resolve(environment.name, undefined, ['L2_AZTEC_NODE_URL'], rollupVersion).get('L2_AZTEC_NODE_URL')!;
    const info = await deploymentAztecNode(url.value).getNodeInfo();
    requireValue(
      info.l1ChainId === environment.chain.chainId && String(info.rollupVersion) === rollupVersion,
      `the Aztec node at ${url.path} serves rollup version ${info.rollupVersion} on chain ${info.l1ChainId}, ` +
        `not ${rollupVersion}; set /l2/${rollupVersion}/L2_AZTEC_NODE_URL for this L2`,
    );
    diagnostic += `\nAZTEC_NODE_URL: ${url.path}`;
    lines.push(`AZTEC_NODE_URL=${url.value}`);
  }
  console.error(diagnostic);
  if (githubEnv) {
    requireValue(process.env.GITHUB_ENV, '--github-env needs GITHUB_ENV');
    appendFileSync(process.env.GITHUB_ENV, `${lines.join('\n')}\n`);
  } else {
    console.log(lines.map(line => `export ${line.replace('=', "='")}'`).join('\n'));
  }
}
