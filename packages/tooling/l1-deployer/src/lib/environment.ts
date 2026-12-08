import { readFileSync } from 'node:fs';
import path from 'node:path';

import { environmentsDirectory, parseJson, record, requireValue, stringField } from './commands.js';
import { playgroundPeriphery } from './periphery_context.js';
import { targetDocument } from './targets.js';

// The chain an environment deploys to: one L1 and the Aztec Registry on it. Receipts record the L1 they were deployed
// against, and every stage checks it with requireL1Chain. Each bridge chooses its L2, a rollup version the Registry
// knows; units that work together check that they share it with requireSameL2.
export type ChainIdentity = {
  chainId: number;
  genesisHash: string;
  registryAddress: string;
  registryCodeHash: string;
};

export type L2Identity = { rollupVersion: string; rollup: string };

export const rollupVersionPattern = /^(0|[1-9][0-9]*)$/;

// zk.money's AWS account and region of the environment, the domain of the CDN that serves its app manifest, and the
// public site where Oxide publishes the environment's bridges file. The names of its AWS resources follow the target
// that deploys it (targets.ts).
export type DeployEnvironment = {
  name: string;
  accountId: string;
  region: string;
  // The tier's config CDN, which serves the environment's app manifest under manifest/v<major>/<environment>/.
  domain: string;
  catalogPrefix: string;
  chain: ChainIdentity;
  oxide: { site: string };
  // Relayers may execute operations that pay less than their gas cost. Only test environments set it.
  allowUnprofitableRelayer: boolean;
  // An accounts seed may adopt contracts that an earlier pipeline deployed. Only environments that have such contracts
  // set it.
  allowAccountsAdoption: boolean;
};

// A 2-16 character lowercase DNS label. Terraform and shell carry literal copies, kept in step by test_unit_id.
export const environmentName = /^[a-z][a-z0-9-]{0,14}[a-z0-9]$/;

const address = /^0x[a-fA-F0-9]{40}$/;
const bytes32 = /^0x[a-fA-F0-9]{64}$/;

// The settings of an environment, in the names of Oxide's profiles: from the target that deploys it
// (targets/<target>.json: its AWS account and region, its L1 and its oxidePeriphery), or, for the local chain that no
// target deploys, from the profile that run_local_root writes beside its seeds.
function environmentFacts(environment: string): Record<string, unknown> {
  const target = targetDocument(environment);
  if (target === undefined) {
    const file = path.join(environmentsDirectory(), 'profiles', `${environment}.json`);
    return record(parseJson(readFileSync(file), file), `environment ${environment} in ${file}`);
  }
  const { manifestCdnDomain, bridgeSite, chain, ...periphery } = record(
    target.oxidePeriphery,
    `${environment} oxidePeriphery`,
  );
  requireValue(typeof periphery.sharedSeeds === 'boolean', `${environment} sharedSeeds must be true or false`);
  return {
    ...periphery,
    accountId: target.awsAccountId,
    region: target.awsRegion,
    domain: manifestCdnDomain,
    chain: { ...record(chain, `${environment} chain`), chainId: target.l1ChainId },
    oxide: { site: bridgeSite },
  };
}

// The chain identity checked in for one environment.
export function environmentChain(name: unknown): ChainIdentity {
  const environment = stringField(name, 'environment', environmentName);
  return playgroundPeriphery(environment)?.source.chain ?? parseChain(environmentFacts(environment).chain, environment);
}

function parseChain(value: unknown, environment: string): ChainIdentity {
  const chain = record(value, `${environment} chain`);
  requireValue(Number.isSafeInteger(chain.chainId) && (chain.chainId as number) > 0, `${environment} chain ID`);
  return {
    chainId: chain.chainId as number,
    genesisHash: stringField(chain.genesisHash, `${environment} genesis hash`, bytes32),
    registryAddress: stringField(chain.registryAddress, `${environment} Registry`, address),
    registryCodeHash: stringField(chain.registryCodeHash, `${environment} Registry code hash`, bytes32),
  };
}

// Fails unless a receipt's recorded L1 (l1ChainId, l1GenesisHash) is the environment's, and it names an L2.
export function requireL1Chain(
  chain: ChainIdentity,
  receipt: { l1ChainId?: unknown; l1GenesisHash?: unknown; rollupVersion?: unknown; rollup?: unknown },
  message: string,
): void {
  requireValue(
    receipt.l1ChainId === chain.chainId &&
      String(receipt.l1GenesisHash).toLowerCase() === chain.genesisHash.toLowerCase() &&
      typeof receipt.rollupVersion === 'string' &&
      rollupVersionPattern.test(receipt.rollupVersion) &&
      typeof receipt.rollup === 'string' &&
      address.test(receipt.rollup),
    message,
  );
}

// Fails unless two receipts are on the same L2.
export function requireSameL2(a: Partial<L2Identity>, b: Partial<L2Identity>, message: string): void {
  requireValue(
    a.rollupVersion !== undefined &&
      a.rollupVersion === b.rollupVersion &&
      String(a.rollup).toLowerCase() === String(b.rollup).toLowerCase(),
    message,
  );
}

export function peripheryContext(name: unknown = process.env.TARGET_ENVIRONMENT) {
  const environment = stringField(name, 'TARGET_ENVIRONMENT', environmentName);
  const playground = playgroundPeriphery(environment);
  if (playground) {
    requireRegion(environment, playground.destination.region);
    return {
      kind: 'playground' as const,
      ...playground,
      policy: { ...playground.policy, allowUnprofitableRelayer: false, allowAccountsAdoption: false },
    };
  }
  const facts = environmentFacts(environment);
  const region = stringField(facts.region, `${environment} region`, /^[a-z]{2}-[a-z]+-[0-9]$/);
  requireRegion(environment, region);
  return {
    kind: 'legacy' as const,
    source: {
      chain: parseChain(facts.chain, environment),
      bridgeSite: stringField(record(facts.oxide, `${environment} oxide`).site, `${environment} Oxide site`, /^https:\/\/[^@]+\/$/),
    },
    destination: {
      scope: environment,
      region,
      accountId: stringField(facts.accountId, `${environment} accountId`, /^[0-9]{12}$/),
      cdnDomain: stringField(facts.domain, `${environment} domain`, /^[a-z0-9][a-z0-9.-]+$/),
      catalogPrefix: stringField(facts.catalogPrefix, `${environment} catalog prefix`, /^[A-Za-z0-9/._-]+\/$/),
    },
    policy: {
      allowUnprofitableRelayer: optionalBoolean(facts.allowUnprofitableRelayer, `${environment} allowUnprofitableRelayer`),
      allowAccountsAdoption: optionalBoolean(facts.allowAccountsAdoption, `${environment} allowAccountsAdoption`),
    },
  };
}

function requireRegion(environment: string, region: string) {
  requireValue(
    !process.env.AWS_REGION || process.env.AWS_REGION === region,
    `AWS_REGION differs from the ${environment} region ${region}`,
  );
}

// The legacy settings shape, backed by the destination for names and the source for chain identity.
export function deployEnvironment(name: unknown = process.env.TARGET_ENVIRONMENT): DeployEnvironment {
  const context = peripheryContext(name);
  const { scope, region, accountId, cdnDomain, catalogPrefix } = context.destination;
  return {
    name: scope,
    region,
    accountId,
    domain: cdnDomain,
    catalogPrefix,
    chain: context.source.chain,
    oxide: { site: context.kind === 'legacy' ? context.source.bridgeSite : new URL('../../', context.source.bridgeManifestUrl).href },
    allowUnprofitableRelayer: context.policy.allowUnprofitableRelayer,
    allowAccountsAdoption: context.policy.allowAccountsAdoption,
  };
}

// Whether an accounts seed of the environment may adopt existing contracts. It reads only the settings, so the names
// stages can check it without the AWS settings that deployEnvironment checks.
export function accountsAdoptionAllowed(name: unknown): boolean {
  const environment = stringField(name, 'environment', environmentName);
  if (playgroundPeriphery(environment)) return false;
  return optionalBoolean(environmentFacts(environment).allowAccountsAdoption, `${environment} allowAccountsAdoption`);
}

// Whether the hashed IDs of one seed share its seed file (seed_name.ts). It reads only the settings.
export function sharedSeeds(name: unknown): boolean {
  const environment = stringField(name, 'environment', environmentName);
  if (playgroundPeriphery(environment)) return false;
  return optionalBoolean(environmentFacts(environment).sharedSeeds, `${environment} sharedSeeds`);
}

function optionalBoolean(value: unknown, what: string): boolean {
  requireValue(value === undefined || typeof value === 'boolean', `${what} must be true or false`);
  return value === true;
}
