import { readFileSync } from 'node:fs';
import path from 'node:path';

import { environmentsDirectory, parseJson, record, requireValue, stringField } from './commands.js';
import { targetDocument } from './targets.js';

export type ChainIdentity = {
  chainId: number;
  genesisHash: string;
  registryAddress: string;
  registryCodeHash: string;
};

export type L2Identity = { rollupVersion: string; rollup: string };

export const rollupVersionPattern = /^(0|[1-9][0-9]*)$/;

export type DeployEnvironment = {
  name: string;
  accountId: string;
  region: string;
  domain: string;
  catalogPrefix: string;
  chain: ChainIdentity;
  oxide: { site: string };
  allowUnprofitableRelayer: boolean;
  allowAccountsAdoption: boolean;
};

export const environmentName = /^[a-z][a-z0-9-]{0,14}[a-z0-9]$/;

const address = /^0x[a-fA-F0-9]{40}$/;
const bytes32 = /^0x[a-fA-F0-9]{64}$/;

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

export function environmentChain(name: unknown): ChainIdentity {
  const environment = stringField(name, 'environment', environmentName);
  const chain = record(environmentFacts(environment).chain, `${environment} chain`);
  requireValue(Number.isSafeInteger(chain.chainId) && (chain.chainId as number) > 0, `${environment} chain ID`);
  return {
    chainId: chain.chainId as number,
    genesisHash: stringField(chain.genesisHash, `${environment} genesis hash`, bytes32),
    registryAddress: stringField(chain.registryAddress, `${environment} Registry`, address),
    registryCodeHash: stringField(chain.registryCodeHash, `${environment} Registry code hash`, bytes32),
  };
}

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

export function requireSameL2(a: Partial<L2Identity>, b: Partial<L2Identity>, message: string): void {
  requireValue(
    a.rollupVersion !== undefined &&
      a.rollupVersion === b.rollupVersion &&
      String(a.rollup).toLowerCase() === String(b.rollup).toLowerCase(),
    message,
  );
}

export function deployEnvironment(name: unknown = process.env.TARGET_ENVIRONMENT): DeployEnvironment {
  const environment = stringField(name, 'TARGET_ENVIRONMENT', environmentName);
  const facts = environmentFacts(environment);
  const region = stringField(facts.region, `${environment} region`, /^[a-z]{2}-[a-z]+-[0-9]$/);
  requireValue(
    !process.env.AWS_REGION || process.env.AWS_REGION === region,
    `AWS_REGION differs from the ${environment} region ${region}`,
  );
  return {
    name: environment,
    region,
    accountId: stringField(facts.accountId, `${environment} accountId`, /^[0-9]{12}$/),
    domain: stringField(facts.domain, `${environment} domain`, /^[a-z0-9][a-z0-9.-]+$/),
    catalogPrefix: stringField(facts.catalogPrefix, `${environment} catalog prefix`, /^[A-Za-z0-9/._-]+\/$/),
    chain: environmentChain(environment),
    oxide: {
      site: stringField(record(facts.oxide, `${environment} oxide`).site, `${environment} Oxide site`, /^https:\/\/[^@]+\/$/),
    },
    allowUnprofitableRelayer: optionalBoolean(facts.allowUnprofitableRelayer, `${environment} allowUnprofitableRelayer`),
    allowAccountsAdoption: accountsAdoptionAllowed(environment),
  };
}

export function accountsAdoptionAllowed(name: unknown): boolean {
  const environment = stringField(name, 'environment', environmentName);
  return optionalBoolean(environmentFacts(environment).allowAccountsAdoption, `${environment} allowAccountsAdoption`);
}

export function sharedSeeds(name: unknown): boolean {
  const environment = stringField(name, 'environment', environmentName);
  return optionalBoolean(environmentFacts(environment).sharedSeeds, `${environment} sharedSeeds`);
}

function optionalBoolean(value: unknown, what: string): boolean {
  requireValue(value === undefined || typeof value === 'boolean', `${what} must be true or false`);
  return value === true;
}
