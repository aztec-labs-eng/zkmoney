import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { type Hex, decodeFunctionResult, keccak256, stringToHex } from 'viem';

import { type ClaimFpcSeed, parseClaimFpcSeed } from '../bridge/claim_fpc_seed.js';
import type { DeriveClaimFpc } from '../bridge/derive_claim_fpc_address.js';
import type { RootCommon } from '../bridge/prepare_bridge_inputs.js';
import { type FeatureContract, parseFeatureContracts, verifiedContracts } from '../feature/feature_record.js';
import {
  address,
  bytes32,
  environmentsDirectory,
  hex64,
  parseJson,
  record,
  requireValue,
  run,
  stringField,
} from '../lib/commands.js';
import { environmentChain, environmentName, requireL1Chain, rollupVersionPattern } from '../lib/environment.js';
import { readArtifact } from '../lib/l1_artifact.js';
import { l1Rpc } from '../lib/l2.js';
import { type CatalogRef, sha256 } from '../lib/s3_catalog_store.js';
import { seedName } from '../lib/seed_name.js';
import { etherplanMixer, parseUnitId } from '../lib/unit_id.js';
import {
  type Store,
  type UnitRecord,
  type UnitSpec,
  canonicalSha256,
  parseRevisionRef,
  publishRevision,
  readCurrent,
  readRecord,
  requireAnchor,
  s3Store,
  sameRef,
  unchangedRevision,
} from '../lib/unit_record.js';
import { type UnitResult, liveDeploymentProof, unitResource } from '../lib/unit_result.js';
import { liveCall, liveCodeHash } from '../names/common.js';
import { type RelaySeed, parseRelaySeed, readRelaySeed } from './relay_seed.js';

type Json = Record<string, unknown>;

// A funder's minimum, in fee-asset wei, and its terms as a spender of the FeePool.
export type FeePoolTerms = {
  minFundableBalance: string;
  amountPerPeriod: string;
  period: string;
  idleTimeout: string;
  activeUntil: string;
  reserve: string;
};

// The fee converter: the Uniswap TJAR factory, the Chainlink ETH/USD feed that its setter reads, and the value of one
// release, in USD with 18 decimals.
export type FeeConverterSeed = {
  factoryAddress: string;
  factoryCodeHash: string;
  ethUsdFeedAddress: string;
  ethUsdFeedCodeHash: string;
  targetUsd: string;
};

// A funder's terms as a seed has them. A person chooses each term, so a seed can lack some.
export type SeedPoolTerms = Partial<FeePoolTerms>;

// The fees of a deployment: the FeePool, its FPCFunderFeePool and RelayFunderFeePool, and the fee converter, whose jar
// pays the pool. The fee asset is the rollup's: the pool holds it, and the converter sells the fees for it.
export type FeesSeed = {
  rollupVersion: string;
  // The ClaimFPC that both funders fund, as the `claim-fpcs` seed of its bridge gives it.
  claimFpc: ClaimFpcSeed;
  feeAsset: { address: string; codeHash: string };
  // The terms of the FPCFunderFeePool that funds `claimFpc`.
  pool: SeedPoolTerms;
  // The terms of the RelayFunderFeePool that funds the relay balance of `claimFpc`.
  relayPool?: SeedPoolTerms;
  converter: FeeConverterSeed;
};
// A fees seed with every term of both funders. Fees deploy only from such a seed.
export type FundedFeesSeed = FeesSeed & { pool: FeePoolTerms; relayPool: FeePoolTerms };
// The seed of a fees record, with every term of each funder that the record names. Its `claimFpc` has the inputs that
// the address of the record's own ClaimFPC derives from, which differ between ClaimFPCs.
export type RecordedFeesSeed = Omit<FeesSeed, 'claimFpc'> & {
  claimFpc: Json;
  pool: FeePoolTerms;
  relayPool?: FeePoolTerms;
};

const seedFields = ['rollupVersion', 'claimFpc', 'feeAsset', 'pool', 'converter'] as const;
const poolFields = [
  'minFundableBalance',
  'amountPerPeriod',
  'period',
  'idleTimeout',
  'activeUntil',
  'reserve',
] as const;
const converterFields = [
  'factoryAddress',
  'factoryCodeHash',
  'ethUsdFeedAddress',
  'ethUsdFeedCodeHash',
  'targetUsd',
] as const;

function exactRecord(value: unknown, fields: readonly string[], what: string): Json {
  const fieldsOf = record(value, what);
  requireValue(
    Object.keys(fieldsOf).sort().join() === [...fields].sort().join(),
    `${what} must contain exactly ${fields.join(', ')}`,
  );
  return fieldsOf;
}

function uintField(value: unknown, what: string, bits: number): bigint {
  const parsed = BigInt(stringField(value, what, /^(0|[1-9][0-9]*)$/));
  requireValue(parsed < 2n ** BigInt(bits), `${what} must fit a uint${bits}`);
  return parsed;
}

// The terms that a seed has for one funder. A rate cap below the minimum leaves the funder unable to fund, so a seed
// with one stops before apply.
function parsePoolTerms(value: unknown, what: string): SeedPoolTerms {
  const pool = record(value, what);
  requireValue(
    Object.keys(pool).every(name => (poolFields as readonly string[]).includes(name)),
    `${what} must contain only ${poolFields.join(', ')}`,
  );
  const uint = (name: (typeof poolFields)[number], bits: number) =>
    name in pool ? uintField(pool[name], `${what} ${name}`, bits) : undefined;
  const minimum = uint('minFundableBalance', 256);
  const rateCap = uint('amountPerPeriod', 192);
  const period = uint('period', 64);
  const idleTimeout = uint('idleTimeout', 64);
  const activeUntil = uint('activeUntil', 64);
  uint('reserve', 192);
  requireValue(minimum !== 0n, `${what} minFundableBalance must be nonzero`);
  requireValue(
    activeUntil === undefined || activeUntil < 2n ** 64n - 1n,
    `${what} activeUntil must be below the uint64 maximum`,
  );
  requireValue(period !== 0n, `${what} period must be nonzero`);
  requireValue(idleTimeout !== 0n, `${what} idleTimeout must be nonzero`);
  requireValue(
    rateCap === undefined || period === undefined || rateCap >= period,
    `${what} amountPerPeriod must refill at least one wei per second of period`,
  );
  requireValue(
    rateCap === undefined || minimum === undefined || rateCap >= minimum,
    `${what} amountPerPeriod must be at least minFundableBalance`,
  );
  return Object.fromEntries(poolFields.filter(name => name in pool).map(name => [name, pool[name] as string]));
}

// The terms that a funder lacks, each as the seed names it under `name`.
function missingTerms(terms: SeedPoolTerms | undefined, name: string): string[] {
  if (!terms) return [name];
  return poolFields.filter(field => !(field in terms)).map(field => `${name}.${field}`);
}

function hasEveryTerm(terms: SeedPoolTerms): terms is FeePoolTerms {
  return poolFields.every(field => field in terms);
}

export function parseFeesSeed(value: unknown): FeesSeed {
  const { claimFpc, ...seed } = parseRecordedSeed(value);
  return { ...seed, claimFpc: parseClaimFpcSeed(claimFpc) };
}

// A fees seed that takes the inputs of any ClaimFPC, as a record can hold them.
function parseRecordedSeed(value: unknown): Omit<FeesSeed, 'claimFpc'> & { claimFpc: Json } {
  const seed = record(value, 'fees seed');
  requireValue(
    seedFields.every(name => name in seed) &&
      Object.keys(seed).every(name => name === 'relayPool' || (seedFields as readonly string[]).includes(name)),
    `fees seed must contain exactly ${seedFields.join(', ')}, with or without relayPool`,
  );
  const feeAsset = exactRecord(seed.feeAsset, ['address', 'codeHash'], 'fees feeAsset');
  const pool = parsePoolTerms(seed.pool, 'fees pool');
  const converter = exactRecord(seed.converter, converterFields, 'fees converter');
  requireValue(
    uintField(converter.targetUsd, 'fees converter targetUsd', 256) > 0n,
    'fees converter targetUsd must be nonzero',
  );
  return {
    rollupVersion: stringField(seed.rollupVersion, 'fees rollup version', rollupVersionPattern),
    claimFpc: record(seed.claimFpc, 'fees claimFpc'),
    feeAsset: {
      address: stringField(feeAsset.address, 'fees feeAsset address', address).toLowerCase(),
      codeHash: stringField(feeAsset.codeHash, 'fees feeAsset codeHash', bytes32),
    },
    pool,
    ...('relayPool' in seed ? { relayPool: parsePoolTerms(seed.relayPool, 'fees relayPool') } : {}),
    converter: {
      factoryAddress: stringField(converter.factoryAddress, 'fees converter factoryAddress', address).toLowerCase(),
      factoryCodeHash: stringField(converter.factoryCodeHash, 'fees converter factoryCodeHash', bytes32),
      ethUsdFeedAddress: stringField(
        converter.ethUsdFeedAddress,
        'fees converter ethUsdFeedAddress',
        address,
      ).toLowerCase(),
      ethUsdFeedCodeHash: stringField(converter.ethUsdFeedCodeHash, 'fees converter ethUsdFeedCodeHash', bytes32),
      targetUsd: converter.targetUsd as string,
    },
  };
}

export function feesSeedFile(environment: string, id: string): string {
  stringField(environment, 'environment', environmentName);
  return path.join(
    environmentsDirectory(),
    'deployments/seeds',
    environment,
    'fees',
    `${seedName(environment, parseUnitId('fees', id))}.json`,
  );
}

export function readFeesSeed(environment: string, id: string): { seed: FeesSeed; sha256: string } {
  const file = feesSeedFile(environment, id);
  requireValue(existsSync(file), `missing checked-in fees seed: ${file}`);
  const bytes = readFileSync(file);
  return { seed: parseFeesSeed(parseJson(bytes, 'fees seed')), sha256: sha256(bytes) };
}

// The seed of fees that deploy: it has every term of both funders.
export function readFundedFeesSeed(environment: string, id: string): { seed: FundedFeesSeed; sha256: string } {
  const { seed, sha256: seedSha256 } = readFeesSeed(environment, id);
  const missing = [...missingTerms(seed.pool, 'pool'), ...missingTerms(seed.relayPool, 'relayPool')];
  requireValue(
    missing.length === 0,
    `fees ${id} need ${missing.join(', ')} in their seed: ${feesSeedFile(environment, id)}`,
  );
  return { seed: seed as FundedFeesSeed, sha256: seedSha256 };
}

// The contracts of the fees module. Fees have a relay funder once a revision appends one.
const feesContracts = ['feeJarThresholdSetter', 'feePool', 'fpcFunderFeePool', 'relayFunderFeePool'];
const funderContracts = ['fpcFunderFeePool', 'relayFunderFeePool'] as const;

// A funder that the owner appended to the FeePool: the ClaimFPC that it funds, the RelayVault of a relay funder, and
// its minimum and spender terms.
export type FeesFunder = {
  contract: (typeof funderContracts)[number];
  address: string;
  fpcBeneficiary: string;
  relayVault?: string;
  terms: FeePoolTerms;
};

export type FeesBody = Json & {
  sourceCommit: string;
  l1ChainId: number;
  l1GenesisHash: string;
  rollupVersion: string;
  rollup: string;
  // The FeePool owner, which also signed the factory call that created the jar.
  owner: string;
  // The L2 address of the ClaimFPC that the latest funders fund.
  fpcBeneficiary: string;
  seed: RecordedFeesSeed;
  seedSha256: string;
  // aztec-relay's deployment, which the root verified, and the SHA-256 of its seed. Fees with a relay funder have them.
  relay?: RelaySeed;
  relaySeedSha256?: string;
  // The FeePool, the TokenJarThresholdSetter and the latest funders: the last FPC funder and the last relay funder.
  contracts: Record<string, FeatureContract>;
  // Every funder that the owner appended to the FeePool, in the order of the appends.
  funders: FeesFunder[];
  // The jar that the factory created, which the forwarding tables pay, and its ExchangeReleaser.
  jar: string;
  releaser: string;
};
export type FeesRecord = UnitRecord<FeesBody>;

function parseFunders(value: unknown): FeesFunder[] {
  requireValue(Array.isArray(value), 'fees funders must be a list');
  return value.map((item, index) => {
    const what = `fees funder ${index}`;
    const contract = record(item, what).contract as FeesFunder['contract'];
    requireValue(funderContracts.includes(contract), `${what} contract must be ${funderContracts.join(' or ')}`);
    const relay = contract === 'relayFunderFeePool';
    const fields = ['contract', 'address', 'fpcBeneficiary', ...(relay ? ['relayVault'] : []), 'terms'];
    const funder = exactRecord(item, fields, what);
    const terms = parsePoolTerms(funder.terms, `${what} terms`);
    requireValue(hasEveryTerm(terms), `${what} lacks ${missingTerms(terms, 'terms').join(', ')}`);
    return {
      contract,
      address: stringField(funder.address, `${what} address`, address).toLowerCase(),
      fpcBeneficiary: stringField(funder.fpcBeneficiary, `${what} FPC beneficiary`, bytes32),
      ...(relay ? { relayVault: stringField(funder.relayVault, `${what} relay vault`, address).toLowerCase() } : {}),
      terms,
    };
  });
}

// The latest funders of fees, as their seed and relay deployment describe them, at `addresses`.
function latestFunders(
  fees: { seed: RecordedFeesSeed; relay?: RelaySeed; fpcBeneficiary: string },
  addresses: { fpcFunderFeePool: string; relayFunderFeePool?: string },
): FeesFunder[] {
  const { seed, relay, fpcBeneficiary } = fees;
  const fpcFunder: FeesFunder = {
    contract: 'fpcFunderFeePool',
    address: addresses.fpcFunderFeePool.toLowerCase(),
    fpcBeneficiary,
    terms: seed.pool,
  };
  if (!relay || !seed.relayPool || !addresses.relayFunderFeePool) return [fpcFunder];
  const relayFunder: FeesFunder = {
    contract: 'relayFunderFeePool',
    address: addresses.relayFunderFeePool.toLowerCase(),
    fpcBeneficiary,
    relayVault: relay.vault.address,
    terms: seed.relayPool,
  };
  return [fpcFunder, relayFunder];
}

// The funders of a revision: `listed`, those of the revision before it, and each funder of `latest` that they lack.
// The FeePool cannot update a listed spender, so a funder that they have keeps its terms.
export function appendFunders(listed: FeesFunder[], latest: FeesFunder[]): FeesFunder[] {
  const funders = [...listed];
  for (const funder of latest) {
    const earlier = funders.find(item => item.address === funder.address);
    requireValue(
      !earlier || canonicalSha256(earlier) === canonicalSha256(funder),
      `the FeePool listed ${funder.contract} ${funder.address} with other terms, and a listed spender keeps its ` +
        'terms; a funder with another minFundableBalance can take the terms of the seed',
    );
    if (!earlier) funders.push(funder);
  }
  return funders;
}

// The fees of a deployment. The jar, the fee asset and the converter are fixed for the ID: the tables pay the jar, and
// the jar keeps the setter it was created with. The funders are a list that only grows, because the FeePool cannot
// update or remove a listed spender: a revision with another ClaimFPC, relay vault or minimum appends another funder,
// and the listed ones stay until they expire. The first FPC funder is part of the anchor.
export const feesUnit: UnitSpec<FeesBody> = {
  kind: 'fees',
  stages: ['deployed'],
  anchoredBy: [],
  fixed: body => {
    const first = body.funders[0]!;
    const { minFundableBalance: _minimum, ...terms } = first.terms;
    return {
      l1ChainId: body.l1ChainId,
      l1GenesisHash: body.l1GenesisHash,
      rollupVersion: body.rollupVersion,
      rollup: body.rollup.toLowerCase(),
      owner: body.owner.toLowerCase(),
      fpcBeneficiary: first.fpcBeneficiary,
      feeAsset: body.seed.feeAsset,
      converter: body.seed.converter,
      terms,
      jar: body.jar,
    };
  },
  facts: ({ sourceCommit: _commit, observed: _observed, ...facts }) => facts,
  parseBody: (r, { id, environment, requires }) => {
    requireL1Chain(environmentChain(environment), r, 'fees were deployed on another chain than their environment');
    const { pool, relayPool, ...seed } = parseRecordedSeed(r.seed);
    requireValue(r.rollupVersion === seed.rollupVersion, 'fees rollup version differs from their seed');
    requireValue(Object.keys(requires).length === 0, 'fees require no other unit');
    requireValue(
      hasEveryTerm(pool) && (!relayPool || hasEveryTerm(relayPool)),
      `the seed of fees ${id} lacks terms of a funder`,
    );
    const relay = r.relay === undefined ? undefined : parseRelaySeed(r.relay);
    const relayParts = [relayPool, relay, r.relaySeedSha256].filter(part => part !== undefined).length;
    requireValue(
      relayParts === 0 || relayParts === 3,
      `fees ${id} must have the terms of a relay funder, a relay deployment and its seed's SHA-256, or none of them`,
    );
    const contracts = parseFeatureContracts(r.contracts);
    const expected = relay ? feesContracts : feesContracts.filter(name => name !== 'relayFunderFeePool');
    requireValue(Object.keys(contracts).join() === expected.join(), `fees contracts must be ${expected.join(', ')}`);
    const fpcBeneficiary = stringField(r.fpcBeneficiary, 'fees FPC beneficiary', bytes32);
    const recordedSeed = { ...seed, pool, ...(relayPool ? { relayPool } : {}) };
    const latest = latestFunders(
      { seed: recordedSeed, relay, fpcBeneficiary },
      {
        fpcFunderFeePool: contracts.fpcFunderFeePool!.address,
        relayFunderFeePool: contracts.relayFunderFeePool?.address,
      },
    );
    // A record can lack `funders`: its funders are then the ones that its own fields describe.
    const funders = r.funders === undefined ? latest : parseFunders(r.funders);
    requireValue(funders[0]?.contract === 'fpcFunderFeePool', `fees ${id} must list an FPC funder first`);
    requireValue(
      new Set(funders.map(funder => funder.address)).size === funders.length,
      `fees ${id} list a funder twice`,
    );
    requireValue(
      latest.every(funder => funders.some(item => canonicalSha256(item) === canonicalSha256(funder))),
      `the funders of fees ${id} lack a funder that their contracts, seed and relay deployment describe`,
    );
    return {
      ...r,
      sourceCommit: stringField(r.sourceCommit, 'fees source commit', /^[0-9a-f]{40}$/),
      l1ChainId: r.l1ChainId as number,
      l1GenesisHash: stringField(r.l1GenesisHash, 'fees L1 genesis hash', bytes32),
      rollupVersion: seed.rollupVersion,
      rollup: stringField(r.rollup, 'fees rollup', address),
      owner: stringField(r.owner, 'fees owner', address),
      fpcBeneficiary,
      seed: recordedSeed,
      seedSha256: stringField(r.seedSha256, 'fees seed SHA-256', hex64),
      ...(relay ? { relay, relaySeedSha256: stringField(r.relaySeedSha256, 'fees relay seed SHA-256', hex64) } : {}),
      contracts,
      funders,
      jar: stringField(r.jar, 'fee jar', address).toLowerCase(),
      releaser: stringField(r.releaser, 'fee jar releaser', address).toLowerCase(),
    };
  },
};

export function readFees(store: Store, ref: unknown): FeesRecord {
  return readRecord(store, feesUnit, ref);
}

// The owner of the jar and its releaser: no one, so only the setter changes the release terms.
export const feeJarOwner = '0x000000000000000000000000000000000000dEaD';
// The threshold of a new jar: no one can pay it, so the jar stays closed until the setter writes a quote.
const closedThreshold = (2n ** 256n - 1n).toString();

// The addresses of the setter and the FeePool that the root deploys, once prepare_root_bindings has measured them.
export type FeesMeasured = { thresholdSetter: string; feePool: string };

// The jar of a fees ID. The factory scopes the jar's salt to its caller, the FeePool owner. The salt comes from the fees
// ID alone, so the jar stays at one address for the ID, whichever tables and bridges pay it.
export function feesJar(environment: string, id: string, common: RootCommon) {
  const { seed } = readFeesSeed(environment, id);
  const owner = common.portalOwner;
  const salt = keccak256(stringToHex(etherplanMixer(environment, 'fees', id)));
  const predicted = run('cast', [
    'call',
    seed.converter.factoryAddress,
    'predictJar(address,bytes32)(address)',
    owner,
    salt,
    '--rpc-url',
    l1Rpc(),
  ]).stdout.trim();
  return { owner, salt, jar: stringField(predicted, 'predicted fee jar', address).toLowerCase() };
}

// The root variables and evidence of one fees ID, with the relay deployment of its relay seed and `listed`, the funders
// of its current revision. `deriveClaimFpc` gives the address of the seed's ClaimFPC. The jar's releaser depends on the
// setter and the FeePool, so it is null until `measured` gives their addresses.
export async function feesInputs(
  environment: string,
  id: string,
  common: RootCommon,
  store: Store,
  deriveClaimFpc: DeriveClaimFpc,
  measured: FeesMeasured | undefined,
) {
  const { seed, sha256: seedSha256 } = readFundedFeesSeed(environment, id);
  const { seed: relay, sha256: relaySeedSha256 } = readRelaySeed(environment, id);
  requireValue(seed.rollupVersion === common.rollupVersion, `fees ${id} serve another L2`);
  const { address: fpcBeneficiary } = await deriveClaimFpc(seed.claimFpc);
  const rpc = l1Rpc();
  const cast = (args: string[]) => run('cast', [...args, '--rpc-url', rpc]).stdout.trim();
  requireValue(
    cast(['call', common.rollup, 'getFeeAsset()(address)']).toLowerCase() === seed.feeAsset.address,
    `fees ${id} pool another token than the rollup's fee asset`,
  );
  const now = BigInt(Math.floor(Date.now() / 1000));
  requireValue(BigInt(seed.pool.activeUntil) > now, `fees ${id}: the funder's activeUntil must be in the future`);
  requireValue(
    BigInt(seed.relayPool.activeUntil) > now,
    `fees ${id}: the relay funder's activeUntil must be in the future`,
  );
  const mixer = etherplanMixer(environment, 'fees', id);
  const { owner, salt, jar } = feesJar(environment, id, common);
  const current = readCurrent(store, feesUnit, id);
  const chain = environmentChain(environment);
  // The funders that the FeePool listed stay, and the first of them is part of the anchor.
  const listed = current?.record.funders ?? [];
  requireAnchor(
    feesUnit,
    current,
    {
      l1ChainId: chain.chainId,
      l1GenesisHash: chain.genesisHash,
      rollupVersion: common.rollupVersion,
      rollup: common.rollup,
      owner,
      seed,
      funders: listed,
      jar,
    } as Partial<FeesBody> as FeesBody,
    {},
  );
  const releaser = measured ? feeJarReleaser(seed, owner, salt, jar, measured, cast) : null;
  return {
    id,
    seed,
    relay,
    fpcBeneficiary,
    listed,
    variables: {
      mixer,
      rollup: common.rollup,
      fundedFpcBeneficiary: fpcBeneficiary,
      feeAssetAddress: seed.feeAsset.address,
      feeAssetCodeHash: seed.feeAsset.codeHash,
      ...seed.pool,
      relayVaultAddress: relay.vault.address,
      relayVaultCodeHash: relay.vault.codeHash,
      relayExecutorAddress: relay.executor.address,
      relayExecutorCodeHash: relay.executor.codeHash,
      oxideWithdrawerAddress: relay.oxideWithdrawer.address,
      oxideWithdrawerCodeHash: relay.oxideWithdrawer.codeHash,
      relayLedger: relay.ledger,
      relayMinFundableBalance: seed.relayPool.minFundableBalance,
      relayAmountPerPeriod: seed.relayPool.amountPerPeriod,
      relayPeriod: seed.relayPool.period,
      relayIdleTimeout: seed.relayPool.idleTimeout,
      relayActiveUntil: seed.relayPool.activeUntil,
      relayReserve: seed.relayPool.reserve,
      feeJarFactoryAddress: seed.converter.factoryAddress,
      feeJarFactoryCodeHash: seed.converter.factoryCodeHash,
      ethUsdFeedAddress: seed.converter.ethUsdFeedAddress,
      ethUsdFeedCodeHash: seed.converter.ethUsdFeedCodeHash,
      feeJarTargetUsd: seed.converter.targetUsd,
      feeJarOwner,
      feeJarClosedThreshold: closedThreshold,
      feeJarSalt: salt,
      feeJar: jar,
      feeJarReleaser: releaser,
    },
    evidence: {
      id,
      seedSha256,
      relaySeedSha256,
      previous: current?.ref ?? null,
      owner,
      fpcBeneficiary,
      jar,
      releaser,
      measured: measured ?? null,
    },
  };
}

// The jar's releaser. Before the jar exists, the factory call simulated from the owner gives it.
function feeJarReleaser(
  seed: FeesSeed,
  owner: string,
  salt: string,
  jar: string,
  measured: FeesMeasured,
  cast: (args: string[]) => string,
): string {
  if (cast(['code', jar]) === '0x') {
    const simulated = cast([
      'call',
      seed.converter.factoryAddress,
      'deploy(address,address,uint256,address,address,bytes32)(address,address)',
      seed.feeAsset.address,
      measured.feePool,
      closedThreshold,
      feeJarOwner,
      measured.thresholdSetter,
      salt,
      '--from',
      owner,
    ]).split('\n')[1];
    return stringField(simulated, 'fee jar releaser', address).toLowerCase();
  }
  const releaser = stringField(cast(['call', jar, 'releaser()(address)']), 'fee jar releaser', address).toLowerCase();
  // A change to the setter's code also moves the setter, and the jar keeps the setter it was created with.
  requireValue(
    cast(['call', releaser, 'configSetter()(address)']).toLowerCase() === measured.thresholdSetter.toLowerCase(),
    `fee jar ${jar} keeps another setter than ${measured.thresholdSetter}; a new setter needs a new fees ID`,
  );
  return releaser;
}

function requireLive(actual: string, expected: string, name: string): void {
  requireValue(actual.toLowerCase() === expected.toLowerCase(), `${name} differs: ${actual}`);
}

// A funder's terms as a spender of the FeePool. The funder itself holds its minimum.
type SpenderTerms = Omit<FeePoolTerms, 'minFundableBalance'>;

// The terms that the FeePool lists a spender with. It has none for a spender that it does not list, and none before it
// is deployed.
function listedTerms(rpc: string, feePool: string, spender: string): SpenderTerms | undefined {
  if (run('cast', ['code', feePool, '--rpc-url', rpc]).stdout.trim() === '0x') return undefined;
  const spenders = decodeFunctionResult({
    abi: readArtifact('FeePool.sol/FeePool.json').abi,
    functionName: 'spenders',
    data: liveCall(rpc, feePool, 'spenders()') as Hex,
  }) as { config: { spender: string } & Record<keyof SpenderTerms, bigint> }[];
  const config = spenders.find(item => item.config.spender.toLowerCase() === spender.toLowerCase())?.config;
  return (
    config && {
      amountPerPeriod: config.amountPerPeriod.toString(),
      period: config.period.toString(),
      idleTimeout: config.idleTimeout.toString(),
      activeUntil: config.activeUntil.toString(),
      reserve: config.reserve.toString(),
    }
  );
}

// Whether the FeePool lists `funder`. It fails for a funder that the pool lists with other terms than the funder's.
function poolLists(rpc: string, feePool: string, funder: FeesFunder): boolean {
  const listed = listedTerms(rpc, feePool, funder.address);
  if (!listed) return false;
  const { minFundableBalance: _minimum, ...terms } = funder.terms;
  const found = JSON.stringify(listed);
  requireValue(
    canonicalSha256(listed) === canonicalSha256(terms),
    `the FeePool lists ${funder.contract} ${funder.address} with ${found}, not the seed's terms, and a listed ` +
      'spender keeps its terms; a funder with another minFundableBalance can take the terms of the seed',
  );
  return true;
}

// Stops a run whose seed gives a funder other terms than the fees' record or the FeePool lists it with. The root
// appends a funder only while the pool does not list it, so it would leave such a funder as it is. `addresses` has the
// FeePool and the funders that the root deploys.
export function requireFunderTerms(
  fees: Pick<Awaited<ReturnType<typeof feesInputs>>, 'seed' | 'relay' | 'fpcBeneficiary' | 'listed'>,
  addresses: { feePool: string; fpcFunderFeePool: string; relayFunderFeePool: string },
  rpc: string,
): void {
  const latest = latestFunders(fees, addresses);
  appendFunders(fees.listed, latest);
  for (const funder of latest) poolLists(rpc, addresses.feePool, funder);
}

// Publishes the fees of the completed root. `evidence` is the fees evidence of prepare_root_inputs, and `unit` is the
// result of the fees module. A revision keeps the funders of the one before it and adds those that the root appended.
// A rerun that verifies the same contracts, jar and relay deployment publishes nothing.
export function publishFees(input: {
  bucket: string;
  environment: string;
  sourceCommit: string;
  evidence: Json;
  rollup: string;
  unit: UnitResult;
}): CatalogRef {
  const { bucket, environment, evidence, unit } = input;
  const id = parseUnitId('fees', evidence.id);
  const store = s3Store(bucket, environment);
  const { seed, sha256: seedSha256 } = readFundedFeesSeed(environment, id);
  requireValue(seedSha256 === evidence.seedSha256, 'fees seed changed since preparation');
  const { seed: relay, sha256: relaySeedSha256 } = readRelaySeed(environment, id);
  requireValue(relaySeedSha256 === evidence.relaySeedSha256, 'relay seed changed since preparation');
  const current = readCurrent(store, feesUnit, id);
  const expected = evidence.previous === null ? null : parseRevisionRef(evidence.previous, environment, 'fees').ref;
  requireValue(sameRef(current?.ref, expected), 'fees current receipt changed since preparation');
  const contracts = verifiedContracts(unit);
  // The externals of the root result are the relay contracts that the root verified.
  const relayContracts = [
    ['relayVault', relay.vault],
    ['relayExecutor', relay.executor],
    ['oxideWithdrawer', relay.oxideWithdrawer],
  ] as const;
  for (const [name, pinned] of relayContracts) {
    requireValue(
      unitResource(unit, 'external', name).address.toLowerCase() === pinned.address,
      `the root result has another ${name} than the relay seed`,
    );
  }
  const jar = stringField(evidence.jar, 'fee jar', address).toLowerCase();
  const releaser = stringField(evidence.releaser, 'fee jar releaser', address).toLowerCase();
  const fpcBeneficiary = stringField(evidence.fpcBeneficiary, 'fees FPC beneficiary', bytes32);
  const { feePool, fpcFunderFeePool, relayFunderFeePool, feeJarThresholdSetter } = contracts;
  requireValue(
    feePool && fpcFunderFeePool && relayFunderFeePool && feeJarThresholdSetter,
    `the root result lacks a fees contract of ${feesContracts.join(', ')}`,
  );
  const latest = latestFunders(
    { seed, relay, fpcBeneficiary },
    { fpcFunderFeePool: fpcFunderFeePool.address, relayFunderFeePool: relayFunderFeePool.address },
  );
  const chain = environmentChain(environment);
  const candidate = {
    stage: 'deployed',
    requires: {},
    sourceCommit: input.sourceCommit,
    l1ChainId: chain.chainId,
    l1GenesisHash: chain.genesisHash,
    rollupVersion: seed.rollupVersion,
    rollup: stringField(input.rollup, 'fees rollup', address),
    owner: stringField(evidence.owner, 'fees owner', address),
    fpcBeneficiary,
    seed,
    seedSha256,
    relay,
    relaySeedSha256,
    contracts,
    funders: appendFunders(current?.record.funders ?? [], latest),
    jar,
    releaser,
  };
  // Fees that would publish nothing keep their current revision. The contracts, the jar and the relay deployment of a
  // new revision are read on the chain first, and the record names the block of that read.
  const unchanged = unchangedRevision(store, feesUnit, id, candidate, { expected });
  if (unchanged) return unchanged;
  const rpc = stringField(process.env.ETH_RPC_URL, 'ETH_RPC_URL');
  for (const [name, resource] of Object.entries(unit.contract ?? {}))
    liveDeploymentProof(rpc, resource, `contract:${name}`);
  // The pool lists each latest funder with the terms of the seed, and the funders fund the ClaimFPC of the run.
  for (const funder of latest) {
    requireValue(
      poolLists(rpc, feePool.address, funder),
      `the FeePool does not list ${funder.contract} ${funder.address}`,
    );
  }
  requireLive(
    liveCall(rpc, fpcFunderFeePool.address, 'L2_BENEFICIARY()(bytes32)'),
    fpcBeneficiary,
    'FPC funder beneficiary',
  );
  requireLive(liveCall(rpc, relayFunderFeePool.address, 'APP()(bytes32)'), fpcBeneficiary, 'relay funder app');
  requireLive(
    liveCall(rpc, relayFunderFeePool.address, 'RELAY_VAULT()(address)'),
    relay.vault.address,
    'relay funder vault',
  );
  for (const [name, pinned] of relayContracts) {
    requireLive(liveCodeHash(pinned.address, rpc), pinned.codeHash, `${name} code hash`);
  }
  requireLive(liveCall(rpc, relay.vault.address, 'EXECUTOR()(address)'), relay.executor.address, 'relay executor');
  requireLive(liveCall(rpc, relay.vault.address, 'LEDGER()(bytes32)'), relay.ledger, 'relay ledger');
  requireLive(liveCall(rpc, jar, 'owner()(address)'), feeJarOwner, 'fee jar owner');
  requireLive(liveCall(rpc, jar, 'releaser()(address)'), releaser, 'fee jar releaser');
  requireLive(liveCall(rpc, releaser, 'configSetter()(address)'), feeJarThresholdSetter.address, 'fee jar setter');
  requireLive(
    liveCall(rpc, feeJarThresholdSetter.address, 'RECIPIENT()(address)'),
    feePool.address,
    'fee jar recipient',
  );
  const observed = { block: run('cast', ['block-number', '--rpc-url', rpc]).stdout.trim() };
  return publishRevision(store, feesUnit, id, { ...candidate, observed }, { expected }).ref;
}
