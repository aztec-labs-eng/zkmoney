import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { AztecAddress } from '@aztec-labs/aztec.js/addresses';

import { address, requireValue, root } from '../lib/commands.js';
import { deploymentAztecNode } from '../lib/aztec_node.js';
import { deployEnvironment, type DeployEnvironment } from '../lib/environment.js';
import { aztecNodeUrlParameter, readRegistryL2, registryL2 } from '../lib/l2.js';
import { s3Store } from '../lib/unit_record.js';
import { aws, configAt, context, field, save, secretValue, state } from './common.js';
import { readRelayerCurrent, requireRelayerAnchor } from './relayer_record.js';
import { addressList, pinnedRelease, readReleases, selectReleases, validateRelayerEntry, type Release } from './selection.js';

export async function prepareRelayer(args: string[]): Promise<void> {
  const [configFile, out, majorArg, portalArg, ...extra] = args;
  requireValue(configFile && out && majorArg && portalArg && !extra.length,
    'usage: relayer_prepare CONFIG_JSON OUT_DIR MAJOR_VERSION PORTAL');
  const target = deployEnvironment();
  const environment = target.name;
  const relayerId = field(process.env.RELAYER_ID, 'RELAYER_ID');
  const bucket = field(process.env.RELEASE_BUCKET, 'RELEASE_BUCKET');
  const store = s3Store(bucket, environment);
  const majorVersion = majorArg;
  let portal = portalArg;
  field(majorVersion, 'major version', /^(0|[1-9][0-9]*)$/);
  portal = field(portal, 'Portal', address).toLowerCase();
  const manifest = `https://${target.domain}/manifest/v${majorVersion}/${environment}/releases.json`;
  const entries = await readReleases(manifest);
  const pinned = pinnedRelease(entries, portal);
  requireRelayerAnchor(readRelayerCurrent(store, relayerId), target.chain.chainId, pinned.rollupVersion);
  const unprofitable = process.env.RELAYER_ALLOW_UNPROFITABLE || 'false';
  requireValue(unprofitable === 'true' || unprofitable === 'false', 'RELAYER_ALLOW_UNPROFITABLE must be true or false');
  requireValue(unprofitable === 'false' || target.allowUnprofitableRelayer,
    `RELAYER_ALLOW_UNPROFITABLE needs allowUnprofitableRelayer in the ${environment} profile`);
  const payoutTokens = addressList(process.env.RELAYER_PAYOUT_TOKENS, 'RELAYER_PAYOUT_TOKENS');
  const excludePortals = addressList(process.env.RELAYER_EXCLUDE_PORTALS, 'RELAYER_EXCLUDE_PORTALS');
  const policy = {
    ...(payoutTokens ? { payoutTokens } : {}),
    ...(excludePortals ? { excludePortals } : {}),
  };
  const file = path.resolve(configFile);
  mkdirSync(path.dirname(file), { recursive: true });
  mkdirSync(path.resolve(out), { recursive: true, mode: 0o700 });
  save(file, {
    environment,
    relayer_id: relayerId,
    aws_region: field(process.env.AWS_REGION, 'AWS_REGION'),
    catalog_bucket: bucket,
    aztec_node_url_parameter: aztecNodeUrlParameter(environment, pinned.rollupVersion),
    major_version: majorVersion,
    manifest_url: manifest,
    portal,
    rollup_version: pinned.rollupVersion,
    policy,
    l1_chain_id: target.chain.chainId,
    allow_unprofitable: unprofitable === 'true',
    ...(process.env.RELAYER_ALARM_TOPIC_ARN ? { alarm_topic_arn: process.env.RELAYER_ALARM_TOPIC_ARN } : {}),
  });
  configAt(file);
}

export async function checkRelayerInputs(args: string[]): Promise<void> {
  const ctx = context(args, 'relayer_check_inputs CONFIG_JSON OUT_DIR');
  const { config, out } = ctx;
  const target = deployEnvironment(config.environment);
  const entries = await readReleases(config.manifest_url);
  const pinned = pinnedRelease(entries, config.portal);
  requireValue(pinned.rollupVersion === config.rollup_version, 'pinned entry changed L2 since prepare');
  const { selected, skipped } = selectReleases(entries, pinned, config.policy);
  for (const { entry, reason } of skipped) console.error(`Not serving deployment ${entry.label}:${entry.portal} (${reason})`);
  const parameter = aws(config, ['ssm', 'get-parameter', '--name', config.aztec_node_url_parameter]);
  const nodeUrl = field((parameter.Parameter as any)?.Value, 'Aztec node URL');
  await checkRollupInputs(target, pinned.rollupVersion, deploymentAztecNode(nodeUrl), selected, config.policy.payoutTokens);
  state(ctx, 'check');
  save(path.join(out, 'relayer-preflight.json'), {
    environment: config.environment, relayerId: config.relayer_id, manifestUrl: config.manifest_url,
    portal: config.portal, rollupVersion: config.rollup_version, policy: config.policy,
    servedPortals: selected.map(entry => entry.portal),
  });
  console.log(`Checked relayer ${config.relayer_id}: ${selected.length} deployment workers`);
}

export async function checkRollupInputs(
  target: DeployEnvironment, rollupVersion: string, node: ReturnType<typeof deploymentAztecNode>,
  selected: Release[], payoutTokens?: string[],
  rpc = secretValue('l1-rpc-url'),
): Promise<void> {
  const playground = target.name.startsWith('plyg-');
  const info = await node.getNodeInfo();
  requireValue(info.l1ChainId === target.chain.chainId && String(info.rollupVersion) === rollupVersion,
    `Aztec node reports chain ${info.l1ChainId} rollup version ${info.rollupVersion}, expected chain ${target.chain.chainId} rollup version ${rollupVersion}`);
  if (playground) {
    requireValue(info.l1ContractAddresses.registryAddress.toString().toLowerCase() === target.chain.registryAddress.toLowerCase(),
      'Aztec node Registry differs from the approved Sepolia Registry');
  }
  requireValue(rpc, 'RELAYER_L1_RPC_URL or RELAYER_L1_RPC_URL_FILE is required');
  const cast = (args: string[]): string => {
    const protectedFailure = `playground L1 RPC ${args[0]} failed`;
    let result: SpawnSyncReturns<string>;
    try {
      result = spawnSync('cast', args, {
        cwd: root, env: { ...process.env, ETH_RPC_URL: rpc }, encoding: 'utf8',
        ...(playground ? { stdio: ['ignore', 'pipe', 'ignore'] as const, timeout: 30_000, maxBuffer: 1024 * 1024 } : {}),
      });
    } catch (error) {
      if (!playground) throw error;
      throw new Error(protectedFailure);
    }
    requireValue(!result.error && result.status === 0,
      playground ? protectedFailure : `cast ${args[0]} failed: ${String(result.stderr)}`);
    return result.stdout.trim();
  };
  requireValue(cast(['chain-id']) === String(target.chain.chainId), 'L1 RPC chain differs from environment');
  const l2 = playground ? readRegistryL2(target.chain.registryAddress, rollupVersion, cast) :
    registryL2(target.chain.registryAddress, rollupVersion, rpc);
  requireValue(info.l1ContractAddresses.rollupAddress.toString().toLowerCase() === l2.rollup.toLowerCase(),
    'Aztec node Rollup differs from Registry');
  const code = (at: string) => requireValue(!['', '0x', '0x0'].includes(cast(['code', at])), `missing L1 code at ${at}`);
  const call = (at: string, signature: string) => cast(['call', at, signature]).toLowerCase();
  for (const entry of selected) {
    requireValue(entry.chainId === String(target.chain.chainId), `deployment ${entry.label} is on another L1`);
    await checkEntry(entry, l2.rollup, code, call, node);
  }
  const tokens = payoutTokens ?? selected.map(entry => entry.token);
  for (const token of new Set(tokens)) {
    code(token);
  }
}

async function checkEntry(entry: Release, rollup: string, code: (address: string) => void,
  call: (address: string, signature: string) => string, node: ReturnType<typeof deploymentAztecNode>): Promise<void> {
  const portal = entry.portal;
  const { executor, withdrawal, funder, broadcaster, underlying, prover } = validateRelayerEntry(entry);
  for (const contract of [portal, executor, withdrawal]) code(contract);
  if (funder !== undefined) code(funder);
  requireValue(call(portal, 'ROLLUP()(address)') === rollup.toLowerCase(), `Portal ${portal} is on another L2`);
  requireValue(call(withdrawal, 'PORTAL()(address)') === portal, `withdrawal executor serves another Portal: ${portal}`);
  requireValue(call(portal, 'L2_TOKEN()(bytes32)') === String(entry.l2Token).toLowerCase(), `Portal ${portal} names another L2 token`);
  requireValue(call(portal, 'UNDERLYING()(address)') === underlying.toLowerCase(),
    `Portal ${portal} underlying differs from its release`);
  // The relayer pays from the prover subsidy. The withdrawal executor pays its own withdrawal subsidy, so the relayer
  // does not use that subsidy.
  if (!/^0x0{40}$/.test(prover)) {
    code(prover);
    requireValue(call(prover, 'PORTAL()(address)') === portal, 'prover subsidy serves another deployment');
    requireValue(call(prover, 'TOKEN()(address)') === underlying.toLowerCase(),
      'prover subsidy token differs from its deployment asset');
  }
  requireValue(await node.getContract(AztecAddress.fromStringUnsafe(broadcaster), 'checkpointed'),
    `Broadcaster ${broadcaster} is not checkpointed`);
  // The app owns operation pricing; this preflight ensures the advertised payout asset is priceable.
}
