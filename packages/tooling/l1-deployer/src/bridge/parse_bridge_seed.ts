import { readFileSync } from 'node:fs';
import path from 'node:path';

import { oxideRoot, parseJson, record, requireValue, stringField } from '../lib/commands.js';
import { environmentName } from '../lib/environment.js';
import { seedName } from '../lib/seed_name.js';
import { sha256 } from '../lib/s3_catalog_store.js';
import { parseUnitId } from '../lib/unit_id.js';

const address = /^0x[a-fA-F0-9]{40}$/;
const bytes32 = /^0x[a-fA-F0-9]{64}$/;
const decimal = /^(0|[1-9][0-9]*)$/;

export type BridgeSeed = {
  underlyingAddress: string;
  underlyingCodeHash: string;
  // The bridge factory whose PortalFactory deploys this bridge's Portal, and whose TeeRegistry the token trusts. The
  // checked-in seed does not name it: the run gives it, and the published seed contains it.
  bridgeFactory: string;
  // The L2 this bridge serves: a rollup version the environment's Aztec Registry knows. It must be the bridge
  // factory's rollup version.
  rollupVersion: string;
  // The Portal caps: the largest amount of one deposit or withdrawal, the rate at which the limit refills, and the
  // limit. The transaction cap is also the L2 token's largest note.
  txAmountCap: string;
  rate: string;
  globalLimit: string;
} & Partial<BridgeGadgetFields>;

// The fields that configure the withdrawal executors of the bridge and their subsidies. A seed from before the split
// has all of them, in their place, so that its published bytes do not change. A seed from after the split has none, and
// zk.money cannot deploy the gadgets of its bridge until it has a source for them.
export type BridgeGadgetFields = {
  // The withdrawal executor always creates its withdrawal subsidy. When this is false, deployment leaves the
  // subsidy's flow pricing at zero, so the subsidy pays nothing.
  withdrawalSubsidyEnabled: boolean;
  // The ETH/USD feed of the withdrawal subsidy. The chain ID 1 DAI FPC funder also uses it.
  withdrawalPriceFeedAddress: string;
  withdrawalPriceFeedCodeHash: string;
  // The fee, in token base units, that the plain withdrawal executor takes from each withdrawal.
  withdrawalFee: string;
};

// The subsidy pricing of the bridge. A seed can leave out any field, which is then "0": that subsidy pays nothing. A seed
// that turns the withdrawal subsidy on must give every field. A seed can also carry the deposit policy of a seed from before the split; the deployer does not read it, because the
// name-core seed gives the config of each row's deposit subsidy.
export type BridgePolicies = {
  pricing: {
    withdrawalSubsidyStartPriceWei: string;
    stablecoinWithdrawalSubsidyStartPriceWei: string;
    refundSubsidyStartPriceWei: string;
    maxSubsidyPerWithdrawal: string;
    maxSubsidyPerStablecoinWithdrawal: string;
    maxSubsidyPerRefund: string;
    subsidyPerProverClaim: string;
  };
};

export type BridgeToken = { name: string; symbol: string; decimals: number };
// The ClaimFPC that the bridge's FPC funder pays Fee Juice to: the inputs of its L2 address. The wallet team deploys
// it, so the bridge only derives the address. A bridge without a ClaimFPC deploys no FPC funder.
export type BridgeClaimFpc = { classId: string; salt: string; passwordHash: string };
export type BridgeSeedDocument = {
  deployment: BridgeSeed;
  policies: BridgePolicies;
  token: BridgeToken;
  claimFpc?: BridgeClaimFpc;
};
// The seed file of a bridge: its seed document without the bridge factory.
export type BridgeSeedFile = Omit<BridgeSeedDocument, 'deployment'> & {
  deployment: Omit<BridgeSeed, 'bridgeFactory'>;
};

const gadgetFieldNames = [
  'withdrawalSubsidyEnabled',
  'withdrawalPriceFeedAddress',
  'withdrawalPriceFeedCodeHash',
  'withdrawalFee',
] as const satisfies readonly (keyof BridgeGadgetFields)[];

const pricingFields = [
  'withdrawalSubsidyStartPriceWei',
  'stablecoinWithdrawalSubsidyStartPriceWei',
  'refundSubsidyStartPriceWei',
  'maxSubsidyPerWithdrawal',
  'maxSubsidyPerStablecoinWithdrawal',
  'maxSubsidyPerRefund',
  'subsidyPerProverClaim',
] as const satisfies readonly (keyof BridgePolicies['pricing'])[];

const seedFields: readonly string[] = [
  'underlyingAddress',
  'underlyingCodeHash',
  'bridgeFactory',
  'rollupVersion',
  'txAmountCap',
  'rate',
  'globalLimit',
  ...gadgetFieldNames,
] satisfies (keyof BridgeSeed)[];

export type PinnedContract = { address: string; codeHash: string };

export function pinnedContract(value: unknown, name: string): PinnedContract {
  const pin = record(value, name);
  requireValue(
    Object.keys(pin).length === 2 && 'address' in pin && 'codeHash' in pin,
    `${name} must contain address and codeHash`,
  );
  return {
    address: stringField(pin.address, `${name}.address`, address),
    codeHash: stringField(pin.codeHash, `${name}.codeHash`, bytes32),
  };
}

export function parseSeed(value: unknown): BridgeSeed {
  const seed = record(value, 'bridge seed');
  const unknown = Object.keys(seed).filter(key => !seedFields.includes(key));
  // The L1 and Registry belong to the environment, the rollup comes from the Registry, the TEE contracts and the
  // refund verifiers come from the bridge factory, salts are derived, and the ClaimFPC has its own section.
  requireValue(unknown.length === 0, `bridge seed has fields it must not carry: ${unknown.join(', ')}`);
  const gadgets = gadgetFieldNames.filter(field => field in seed);
  requireValue(
    gadgets.length === 0 || gadgets.length === gadgetFieldNames.length,
    `bridge seed must have all of ${gadgetFieldNames.join(', ')} or none`,
  );
  const txAmountCap = stringField(seed.txAmountCap, 'txAmountCap', decimal);
  requireValue(BigInt(txAmountCap) > 0n && BigInt(txAmountCap) < 2n ** 128n, 'txAmountCap must be a nonzero uint128');
  return {
    underlyingAddress: stringField(seed.underlyingAddress, 'underlyingAddress', address),
    underlyingCodeHash: stringField(seed.underlyingCodeHash, 'underlyingCodeHash', bytes32),
    bridgeFactory: parseUnitId('bridgeFactory', seed.bridgeFactory, 'bridgeFactory'),
    rollupVersion: stringField(seed.rollupVersion, 'rollupVersion', decimal),
    txAmountCap,
    rate: stringField(seed.rate, 'rate', decimal),
    globalLimit: stringField(seed.globalLimit, 'globalLimit', decimal),
    ...(gadgets.length === 0 ? {} : parseGadgetFields(seed)),
  };
}

function parseGadgetFields(seed: Record<string, unknown>): BridgeGadgetFields {
  requireValue(typeof seed.withdrawalSubsidyEnabled === 'boolean', 'invalid withdrawalSubsidyEnabled');
  return {
    withdrawalSubsidyEnabled: seed.withdrawalSubsidyEnabled as boolean,
    // The withdrawal executor's constructor creates a subsidy that needs a feed with code.
    withdrawalPriceFeedAddress: stringField(seed.withdrawalPriceFeedAddress, 'withdrawalPriceFeedAddress', address),
    withdrawalPriceFeedCodeHash: stringField(seed.withdrawalPriceFeedCodeHash, 'withdrawalPriceFeedCodeHash', bytes32),
    withdrawalFee: stringField(seed.withdrawalFee, 'withdrawalFee', decimal),
  };
}

// The gadget fields of the seed of bridge `id`, which deploying its gadgets needs.
export function bridgeGadgetFields(seed: BridgeSeed, id: string): BridgeGadgetFields {
  const { withdrawalSubsidyEnabled, withdrawalPriceFeedAddress, withdrawalPriceFeedCodeHash, withdrawalFee } = seed;
  requireValue(
    withdrawalSubsidyEnabled !== undefined &&
      withdrawalPriceFeedAddress !== undefined &&
      withdrawalPriceFeedCodeHash !== undefined &&
      withdrawalFee !== undefined,
    `the seed of bridge ${id} has no withdrawal executor fields (${gadgetFieldNames.join(', ')}), so zk.money cannot ` +
      'deploy its gadgets',
  );
  return { withdrawalSubsidyEnabled, withdrawalPriceFeedAddress, withdrawalPriceFeedCodeHash, withdrawalFee };
}

export function parseClaimFpc(value: unknown): BridgeClaimFpc {
  const claimFpc = record(value, 'claimFpc');
  const fields = ['classId', 'salt', 'passwordHash'];
  requireValue(
    Object.keys(claimFpc).length === fields.length && fields.every(field => field in claimFpc),
    'claimFpc must contain only classId, salt, and passwordHash',
  );
  const [classId, salt, passwordHash] = fields.map(field =>
    stringField(claimFpc[field], `claimFpc.${field}`, bytes32).toLowerCase(),
  );
  requireValue(!/^0x0{64}$/.test(classId!), 'claimFpc.classId must be nonzero');
  return { classId: classId!, salt: salt!, passwordHash: passwordHash! };
}

// A missing pricing field is "0", unless the seed turns the withdrawal subsidy on: then the seed must give every field.
function parsePricing(value: unknown, subsidized: boolean): BridgePolicies['pricing'] {
  const pricing = record(value, 'policies.pricing');
  const unexpected = Object.keys(pricing).filter(field => !(pricingFields as readonly string[]).includes(field));
  requireValue(unexpected.length === 0, `policies.pricing has unexpected fields: ${unexpected.join(', ')}`);
  const missing = pricingFields.filter(field => !(field in pricing));
  requireValue(
    !subsidized || missing.length === 0,
    `policies.pricing of a bridge with the withdrawal subsidy on misses ${missing.join(', ')}`,
  );
  return Object.fromEntries(
    pricingFields.map(field => [
      field,
      field in pricing ? stringField(pricing[field], `policies.pricing.${field}`, decimal) : '0',
    ]),
  ) as BridgePolicies['pricing'];
}

export function parseSeedDocument(value: unknown): BridgeSeedDocument {
  const document = record(value, 'bridge seed document');
  const unknown = Object.keys(document).filter(
    section => !['deployment', 'policies', 'token', 'claimFpc'].includes(section),
  );
  requireValue(
    unknown.length === 0 && ['deployment', 'policies', 'token'].every(section => section in document),
    'bridge seed document must contain deployment, policies and token, and can contain claimFpc',
  );
  const token = record(document.token, 'bridge token');
  requireValue(
    Object.keys(token).length === 3 && ['name', 'symbol', 'decimals'].every(field => field in token),
    'bridge token must contain name, symbol, and decimals',
  );
  const name = stringField(token.name, 'bridge token name');
  const symbol = stringField(token.symbol, 'bridge token symbol');
  requireValue(
    !name.startsWith('PENDING_') && Buffer.byteLength(name, 'utf8') <= 31,
    'bridge token name must be reviewed and fit in 31 bytes',
  );
  requireValue(
    !symbol.startsWith('PENDING_') && Buffer.byteLength(symbol, 'utf8') <= 31,
    'bridge token symbol must be reviewed and fit in 31 bytes',
  );
  requireValue(
    Number.isInteger(token.decimals) && (token.decimals as number) >= 0 && (token.decimals as number) <= 255,
    'bridge token decimals must be an integer from 0 to 255',
  );
  const policies = record(document.policies, 'policies');
  requireValue(
    'pricing' in policies && Object.keys(policies).every(policy => policy === 'pricing' || policy === 'deposits'),
    'policies must contain pricing, and can contain deposits',
  );
  const deployment = parseSeed(document.deployment);
  return {
    deployment,
    policies: { pricing: parsePricing(policies.pricing, deployment.withdrawalSubsidyEnabled === true) },
    token: { name, symbol, decimals: token.decimals as number },
    ...(document.claimFpc === undefined ? {} : { claimFpc: parseClaimFpc(document.claimFpc) }),
  };
}

// Published seed bytes contain only deployment inputs. Token metadata, policy and the ClaimFPC stay in the checked-in
// document; the deployed token address is fixed in the bridge receipt.
export function deploymentSeedBytes(document: BridgeSeedDocument): Buffer {
  return Buffer.from(`${JSON.stringify(document.deployment, null, 2)}\n`);
}

export function deploymentSeedSha256(document: BridgeSeedDocument): string {
  return sha256(deploymentSeedBytes(document));
}

// The directory of Oxide's checked-in seeds, where the bridge seeds stay. Only tests set OXIDE_SEEDS_DIR, to read
// seeds from a temporary directory and not write into the source tree.
export function seedsDirectory(): string {
  return process.env.OXIDE_SEEDS_DIR || path.join(oxideRoot, 'environments/deployments/seeds');
}

// The path of the seed file of one bridge in one environment.
function seedPath(environment: unknown, bridgeId: unknown): string {
  return path.join(
    seedsDirectory(),
    stringField(environment, 'environment', environmentName),
    'bridges',
    `${seedName(environment, parseUnitId('bridge', bridgeId))}.json`,
  );
}

// The seed file of one bridge.
export function readSeedFile(environment: unknown, bridgeId: unknown): BridgeSeedFile {
  return parseSeedFile(parseJson(readFileSync(seedPath(environment, bridgeId)), 'bridge seed'));
}

// A bridge seed file. It must not name a bridge factory: the run gives the factory.
export function parseSeedFile(value: unknown): BridgeSeedFile {
  const document = record(value, 'bridge seed');
  const deployment = record(document.deployment, 'bridge seed deployment');
  requireValue(
    !('bridgeFactory' in deployment),
    'a bridge seed file must not name its bridge factory; the run gives it',
  );
  // Parse with a stand-in factory, so that the checks stay those of a published seed, then drop it.
  const { deployment: parsed, ...rest } = parseSeedDocument({
    ...document,
    deployment: { ...deployment, bridgeFactory: 'bfc-stand-in' },
  });
  const { bridgeFactory: _factory, ...withoutFactory } = parsed;
  return { ...rest, deployment: withoutFactory };
}

// The seed document of a bridge of `bridgeFactory`. Its deployment section, which the catalog publishes, has the same
// fields in the same order as a seed that names its factory.
export function withBridgeFactory(seed: BridgeSeedFile, bridgeFactory: string): BridgeSeedDocument {
  return parseSeedDocument({ ...seed, deployment: { ...seed.deployment, bridgeFactory } });
}

// The seed document that a bridge of `bridgeFactory` deploys from its seed file.
export function readSeedDocument(environment: unknown, bridgeId: unknown, bridgeFactory: string): BridgeSeedDocument {
  return withBridgeFactory(readSeedFile(environment, bridgeId), bridgeFactory);
}
