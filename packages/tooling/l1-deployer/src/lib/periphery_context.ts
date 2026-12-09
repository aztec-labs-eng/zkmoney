import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

import { address, bytes32, hex64, parseJson, record, repoRoot, requireValue, stringField } from './commands.js';
import type { ChainIdentity } from './environment.js';

export const playgroundScope = /^plyg-([a-z](?:[a-z0-9-]{0,6}[a-z0-9])?)$/;

function jsonFile(file: string): Record<string, unknown> {
  return record(parseJson(readFileSync(file), file), file);
}

// The run supplies a resolved target file and its sibling bridge snapshot, not a registered deploy target.
export function playgroundPeriphery(environment: string | undefined) {
  const input = process.env.PERIPHERY_RESOLVED_TARGET;
  if (input === undefined && !environment?.startsWith('plyg-')) return undefined;
  const deployment = playgroundScope.exec(environment ?? '')?.[1];
  requireValue(deployment, 'PERIPHERY_RESOLVED_TARGET requires a plyg-<name> destination');
  requireValue(input, `PERIPHERY_RESOLVED_TARGET is required for ${environment}`);
  const scope = `plyg-${deployment}`;
  const file = realpathSync(input);
  const targets = path.join(repoRoot, 'targets');
  requireValue(
    path.basename(file) === `${scope}.json` && !file.startsWith(`${targets}${path.sep}`),
    `expected a run-scoped ${scope}.json outside targets/`,
  );
  const resolved = jsonFile(file);
  const destination = record(resolved.destination, 'periphery destination');
  const template = jsonFile(path.join(targets, 'playground.json'));
  const domain = `${deployment}.${template.domain}`;
  const ssmPrefix = `/obsidion/plyg/deployments/${deployment}`;
  const stateKey = `iac/envs/plyg/deployments/${deployment}/terraform.tfstate`;
  const accountId = stringField(
    process.env.PLYG_AWS_ACCOUNT_ID || template.awsAccountId,
    'playground AWS account ID',
    /^\d{12}$/,
  );
  const region = stringField(
    process.env.PLYG_AWS_REGION || template.awsRegion,
    'playground AWS region',
    /^[a-z]{2}-[a-z]+-\d$/,
  );
  const stateBucket = stringField(
    process.env.PLYG_STATE_BUCKET || template.stateBucket,
    'playground state bucket',
    /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/,
  );
  requireValue(
    destination.scope === scope &&
      destination.profilePrefix === scope &&
      destination.target === `playground/${deployment}` &&
      destination.deployment === deployment &&
      destination.environment === 'playground' &&
      destination.generation === 'v6' &&
      destination.ssmPrefix === ssmPrefix &&
      destination.peripherySsmPrefix === `${ssmPrefix}/periphery/` &&
      destination.domain === domain &&
      destination.cdnDomain === `cdn.${domain}` &&
      destination.resolverDomain === `resolver-${deployment}.${template.domain}` &&
      destination.terraformRoot === 'playground/app' &&
      destination.stateKey === stateKey &&
      destination.awsAccountId === accountId &&
      destination.awsRegion === region &&
      destination.stateBucket === stateBucket,
    `resolved periphery destination does not match ${scope}`,
  );

  const source = record(resolved.source, 'bridge source');
  const approval = jsonFile(path.join(targets, 'playground-sources/global-dev.json'));
  requireValue(
    source.profile === 'global-dev' &&
      source.profile === approval.profile &&
      source.bridgeManifestUrl === approval.bridgeManifestUrl,
    'bridge source does not match the approved global-dev profile',
  );
  const approvedL1 = record(approval.l1, 'approved source L1');
  const l1 = record(source.l1, 'resolved source L1');
  const chain: ChainIdentity = {
    chainId: 11155111,
    genesisHash: stringField(approvedL1.genesisHash, 'approved genesis hash', bytes32),
    registryAddress: stringField(approvedL1.registryAddress, 'approved Registry address', address),
    registryCodeHash: stringField(approvedL1.registryCodeHash, 'approved Registry code hash', bytes32),
  };
  requireValue(
    approvedL1.chainId === template.l1ChainId &&
      Object.entries(chain).every(([key, value]) => approvedL1[key] === value && l1[key] === value),
    'bridge source L1 does not match the approved Sepolia identity',
  );
  const policy = record(resolved.policy, 'periphery policy');
  const recipe = record(policy.peripheryRecipe, 'periphery recipe');
  const approvedPolicy = record(template.policy, 'approved periphery policy');
  const approvedRecipe = record(approvedPolicy.peripheryRecipe, 'approved periphery recipe');
  const keys = approvedRecipe.walletBridgeKeys as string[];
  const requestedKeys = recipe.walletBridgeKeys;
  requireValue(
    policy.resolverRequired === true &&
      (policy.relayer === 'shared' || policy.relayer === 'dedicated') &&
      recipe.name === approvedRecipe.name &&
      Array.isArray(requestedKeys) &&
      requestedKeys.length === keys.length &&
      keys.every((key, i) => requestedKeys[i] === key),
    'resolved periphery policy does not match the playground recipe',
  );
  const snapshot = record(source.snapshot, 'bridge snapshot');
  const sha256 = stringField(snapshot.sha256, 'bridge snapshot SHA-256', hex64);
  requireValue(snapshot.file === `bridge-${sha256}.json`, 'invalid bridge snapshot file');
  const snapshotPath = path.join(path.dirname(file), snapshot.file);
  const bridgeManifestUrl = stringField(approval.bridgeManifestUrl, 'approved bridge manifest URL');
  const rows = source.bridges;
  requireValue(Array.isArray(rows) && rows.length === keys.length, 'resolved source has the wrong wallet rows');
  const bridges = Object.fromEntries(
    rows.map((row: unknown, i) => {
      const bridge = record(row, 'resolved bridge');
      requireValue(bridge.key === keys[i], `resolved source is missing wallet row ${keys[i]}`);
      return [
        keys[i]!,
        {
          bridgeId: stringField(bridge.bridgeId, 'resolved bridge ID'),
          portal: stringField(bridge.portal, 'resolved bridge Portal', address).toLowerCase(),
        },
      ];
    }),
  );
  const primaryPortal = stringField(source.primaryPortal, 'primary Portal', address).toLowerCase();
  requireValue(primaryPortal === bridges.dai?.portal, 'primary Portal must match the DAI wallet row');
  const rollupVersion = stringField(source.rollupVersion, 'advertised rollup version', /^(0|[1-9]\d{0,77})$/);
  requireValue(BigInt(rollupVersion) < 1n << 256n, 'advertised rollup version must fit uint256');

  return {
    source: {
      profile: 'global-dev',
      chain,
      l1RpcUrl: stringField(template.l1RpcUrl, 'approved Sepolia L1 RPC URL', /^https:\/\/[^@]+$/),
      bridgeManifestUrl,
      contractDeployments: record(approval.contractDeployments, 'approved playground contract sources'),
      deploymentId: stringField(source.deploymentId, 'Oxide deployment ID'),
      rollupVersion,
      primaryPortal,
      bridges,
      snapshot: { path: snapshotPath, sha256 },
    },
    destination: {
      scope,
      tier: 'dev' as const,
      accountId,
      region,
      stateBucket,
      terraformRoot: 'playground/app',
      stateKey,
      ssmPrefix,
      ssmPath: `${ssmPrefix}/periphery`,
      factsPath: `${ssmPrefix}/periphery/facts`,
      catalogPrefix: `playgrounds/${scope}/`,
      cdnDomain: `cdn.${domain}`,
      resolverDomain: `resolver-${deployment}.${template.domain}`,
    },
    policy: { relayer: policy.relayer, resolverRequired: true },
  };
}
