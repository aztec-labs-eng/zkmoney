import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { keccak256, stringToHex } from 'viem';

import { deriveClaimFpcAddress } from '../bridge/derive_claim_fpc_address.js';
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
import { l1Rpc } from '../lib/l2.js';
import { type CatalogRef, sha256 } from '../lib/s3_catalog_store.js';
import { seedName } from '../lib/seed_name.js';
import { etherplanMixer, parseUnitId } from '../lib/unit_id.js';
import {
  type Store,
  type UnitRecord,
  type UnitSpec,
  parseRevisionRef,
  publishRevision,
  readCurrent,
  readRecord,
  requireAnchor,
  s3Store,
  sameRef,
  unchangedRevision,
} from '../lib/unit_record.js';
import { type UnitResult, liveDeploymentProof } from '../lib/unit_result.js';
import { liveCall } from '../names/common.js';

type Json = Record<string, unknown>;

// The FPCFunderFeePool's minimum, in fee-asset wei, and its terms as a spender of the FeePool.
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

// The ClaimFPC that the funder bridges to, as the bridge's `claim-fpcs` seed gives it: its L2 address derives from them.
export type ClaimFpcSeed = { classId: string; salt: string; passwordHash: string };

// The fees of a deployment: the FeePool, its FPCFunderFeePool and the fee converter, whose jar pays the pool. The fee
// asset is the rollup's: the pool holds it, and the converter sells the fees for it.
export type FeesSeed = {
  rollupVersion: string;
  claimFpc: ClaimFpcSeed;
  feeAsset: { address: string; codeHash: string };
  pool: FeePoolTerms;
  converter: FeeConverterSeed;
};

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

// A rate cap below the minimum leaves the funder unable to fund, so a seed with one stops before apply.
export function parseFeesSeed(value: unknown): FeesSeed {
  const seed = exactRecord(value, ['rollupVersion', 'claimFpc', 'feeAsset', 'pool', 'converter'], 'fees seed');
  const claimFpc = exactRecord(seed.claimFpc, ['classId', 'salt', 'passwordHash'], 'fees claimFpc');
  const feeAsset = exactRecord(seed.feeAsset, ['address', 'codeHash'], 'fees feeAsset');
  const pool = exactRecord(seed.pool, poolFields, 'fees pool');
  const minimum = uintField(pool.minFundableBalance, 'fees pool minFundableBalance', 256);
  const rateCap = uintField(pool.amountPerPeriod, 'fees pool amountPerPeriod', 192);
  const period = uintField(pool.period, 'fees pool period', 64);
  const idleTimeout = uintField(pool.idleTimeout, 'fees pool idleTimeout', 64);
  const activeUntil = uintField(pool.activeUntil, 'fees pool activeUntil', 64);
  uintField(pool.reserve, 'fees pool reserve', 192);
  requireValue(minimum > 0n, 'fees pool minFundableBalance must be nonzero');
  requireValue(activeUntil < 2n ** 64n - 1n, 'fees pool activeUntil must be below the uint64 maximum');
  requireValue(period > 0n, 'fees pool period must be nonzero');
  requireValue(idleTimeout > 0n, 'fees pool idleTimeout must be nonzero');
  requireValue(rateCap >= period, 'fees pool amountPerPeriod must refill at least one wei per second of period');
  requireValue(rateCap >= minimum, 'fees pool amountPerPeriod must be at least minFundableBalance');
  const converter = exactRecord(seed.converter, converterFields, 'fees converter');
  requireValue(
    uintField(converter.targetUsd, 'fees converter targetUsd', 256) > 0n,
    'fees converter targetUsd must be nonzero',
  );
  return {
    rollupVersion: stringField(seed.rollupVersion, 'fees rollup version', rollupVersionPattern),
    claimFpc: {
      classId: stringField(claimFpc.classId, 'fees claimFpc classId', bytes32),
      salt: stringField(claimFpc.salt, 'fees claimFpc salt', bytes32),
      passwordHash: stringField(claimFpc.passwordHash, 'fees claimFpc passwordHash', bytes32),
    },
    feeAsset: {
      address: stringField(feeAsset.address, 'fees feeAsset address', address).toLowerCase(),
      codeHash: stringField(feeAsset.codeHash, 'fees feeAsset codeHash', bytes32),
    },
    pool: Object.fromEntries(poolFields.map(name => [name, pool[name] as string])) as FeePoolTerms,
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

export function readFeesSeed(environment: string, id: string): { seed: FeesSeed; sha256: string } {
  stringField(environment, 'environment', environmentName);
  parseUnitId('fees', id);
  const file = path.join(
    environmentsDirectory(),
    'deployments/seeds',
    environment,
    'fees',
    `${seedName(environment, id)}.json`,
  );
  requireValue(existsSync(file), `missing checked-in fees seed: ${file}`);
  const bytes = readFileSync(file);
  return { seed: parseFeesSeed(parseJson(bytes, 'fees seed')), sha256: sha256(bytes) };
}

// The contracts of the fees module.
const feesContracts = ['feeJarThresholdSetter', 'feePool', 'fpcFunderFeePool'];

export type FeesBody = Json & {
  sourceCommit: string;
  l1ChainId: number;
  l1GenesisHash: string;
  rollupVersion: string;
  rollup: string;
  // The FeePool owner, which also signed the factory call that created the jar.
  owner: string;
  // The L2 address of the ClaimFPC that the funder bridges to.
  fpcBeneficiary: string;
  seed: FeesSeed;
  seedSha256: string;
  // The FeePool, the FPCFunderFeePool and the TokenJarThresholdSetter.
  contracts: Record<string, FeatureContract>;
  // The jar that the factory created, which the forwarding tables pay, and its ExchangeReleaser.
  jar: string;
  releaser: string;
};
export type FeesRecord = UnitRecord<FeesBody>;

// The fees of a deployment. The jar, the funded FPC, the fee asset, the converter and the funder's spender terms
// are fixed for the ID: the tables pay the jar, the FeePool cannot update a listed spender, and the jar keeps the setter
// it was created with. A revision can redeploy the funder with another minimum, which the owner appends as a new
// spender.
export const feesUnit: UnitSpec<FeesBody> = {
  kind: 'fees',
  stages: ['deployed'],
  anchoredBy: [],
  fixed: body => {
    const { minFundableBalance: _minimum, ...terms } = body.seed.pool;
    return {
      l1ChainId: body.l1ChainId,
      l1GenesisHash: body.l1GenesisHash,
      rollupVersion: body.rollupVersion,
      rollup: body.rollup.toLowerCase(),
      owner: body.owner.toLowerCase(),
      fpcBeneficiary: body.fpcBeneficiary,
      feeAsset: body.seed.feeAsset,
      converter: body.seed.converter,
      terms,
      jar: body.jar,
    };
  },
  facts: ({ sourceCommit: _commit, observed: _observed, ...facts }) => facts,
  parseBody: (r, { environment, requires }) => {
    requireL1Chain(environmentChain(environment), r, 'fees were deployed on another chain than their environment');
    const seed = parseFeesSeed(r.seed);
    requireValue(r.rollupVersion === seed.rollupVersion, 'fees rollup version differs from their seed');
    requireValue(Object.keys(requires).length === 0, 'fees require no other unit');
    const contracts = parseFeatureContracts(r.contracts);
    requireValue(
      Object.keys(contracts).join() === feesContracts.join(),
      `fees contracts must be ${feesContracts.join(', ')}`,
    );
    return {
      ...r,
      sourceCommit: stringField(r.sourceCommit, 'fees source commit', /^[0-9a-f]{40}$/),
      l1ChainId: r.l1ChainId as number,
      l1GenesisHash: stringField(r.l1GenesisHash, 'fees L1 genesis hash', bytes32),
      rollupVersion: seed.rollupVersion,
      rollup: stringField(r.rollup, 'fees rollup', address),
      owner: stringField(r.owner, 'fees owner', address),
      fpcBeneficiary: stringField(r.fpcBeneficiary, 'fees FPC beneficiary', bytes32),
      seed,
      seedSha256: stringField(r.seedSha256, 'fees seed SHA-256', hex64),
      contracts,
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
export function feesJar(environment: string, id: string, common: RootCommon, { seed } = readFeesSeed(environment, id)) {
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

// The root variables and evidence of one fees ID. The jar's releaser depends on the setter and the FeePool, so it is
// null until `measured` gives their addresses.
export async function feesInputs(
  environment: string,
  id: string,
  common: RootCommon,
  store: Store,
  measured: FeesMeasured | undefined,
  seedInput = readFeesSeed(environment, id),
  claimFpcBeneficiary?: string,
) {
  const { seed, sha256: seedSha256 } = seedInput;
  requireValue(seed.rollupVersion === common.rollupVersion, `fees ${id} serve another L2`);
  const fpcBeneficiary = claimFpcBeneficiary ?? (await deriveClaimFpcAddress(seed.claimFpc));
  const rpc = l1Rpc();
  const cast = (args: string[]) => run('cast', [...args, '--rpc-url', rpc]).stdout.trim();
  requireValue(
    cast(['call', common.rollup, 'getFeeAsset()(address)']).toLowerCase() === seed.feeAsset.address,
    `fees ${id} pool another token than the rollup's fee asset`,
  );
  requireValue(
    BigInt(seed.pool.activeUntil) > BigInt(Math.floor(Date.now() / 1000)),
    `fees ${id}: the funder's activeUntil must be in the future`,
  );
  const mixer = etherplanMixer(environment, 'fees', id);
  const { owner, salt, jar } = feesJar(environment, id, common, seedInput);
  const current = readCurrent(store, feesUnit, id);
  const chain = environmentChain(environment);
  requireAnchor(
    feesUnit,
    current,
    {
      l1ChainId: chain.chainId,
      l1GenesisHash: chain.genesisHash,
      rollupVersion: common.rollupVersion,
      rollup: common.rollup,
      owner,
      fpcBeneficiary,
      seed,
      jar,
    } as FeesBody,
    {},
  );
  const releaser = measured ? feeJarReleaser(seed, owner, salt, jar, measured, cast) : null;
  return {
    id,
    seed,
    variables: {
      mixer,
      rollup: common.rollup,
      fundedFpcBeneficiary: fpcBeneficiary,
      feeAssetAddress: seed.feeAsset.address,
      feeAssetCodeHash: seed.feeAsset.codeHash,
      ...seed.pool,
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

// Publishes the fees of the completed root. `evidence` is the fees evidence of prepare_root_inputs, and `unit` is the
// result of the fees module. A rerun that
// verifies the same contracts and jar publishes nothing.
export function publishFees(input: {
  bucket: string;
  environment: string;
  sourceCommit: string;
  evidence: Json;
  rollup: string;
  unit: UnitResult;
  generated?: ReturnType<typeof readFeesSeed>;
}): CatalogRef {
  const { bucket, environment, evidence, unit } = input;
  const id = parseUnitId('fees', evidence.id);
  const store = s3Store(bucket, environment);
  const { seed, sha256: seedSha256 } = input.generated ?? readFeesSeed(environment, id);
  requireValue(seedSha256 === evidence.seedSha256, 'fees seed changed since preparation');
  const current = readCurrent(store, feesUnit, id);
  const expected = evidence.previous === null ? null : parseRevisionRef(evidence.previous, environment, 'fees').ref;
  requireValue(sameRef(current?.ref, expected), 'fees current receipt changed since preparation');
  const contracts = verifiedContracts(unit);
  const jar = stringField(evidence.jar, 'fee jar', address).toLowerCase();
  const releaser = stringField(evidence.releaser, 'fee jar releaser', address).toLowerCase();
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
    fpcBeneficiary: stringField(evidence.fpcBeneficiary, 'fees FPC beneficiary', bytes32),
    seed,
    seedSha256,
    contracts,
    jar,
    releaser,
  };
  // Fees that would publish nothing keep their current revision. The contracts and the jar of a new revision are read
  // on the chain first, and the record names the block of that read.
  const unchanged = unchangedRevision(store, feesUnit, id, candidate, { expected });
  if (unchanged) return unchanged;
  const rpc = stringField(process.env.ETH_RPC_URL, 'ETH_RPC_URL');
  for (const [name, resource] of Object.entries(unit.contract ?? {}))
    liveDeploymentProof(rpc, resource, `contract:${name}`);
  const { feePool, fpcFunderFeePool, feeJarThresholdSetter } = contracts;
  requireLive(
    liveCall(rpc, feePool!.address, 'isListed(address)(bool)', [fpcFunderFeePool!.address]),
    'true',
    'FeePool listing of the funder',
  );
  requireLive(liveCall(rpc, jar, 'owner()(address)'), feeJarOwner, 'fee jar owner');
  requireLive(liveCall(rpc, jar, 'releaser()(address)'), releaser, 'fee jar releaser');
  requireLive(liveCall(rpc, releaser, 'configSetter()(address)'), feeJarThresholdSetter!.address, 'fee jar setter');
  requireLive(
    liveCall(rpc, feeJarThresholdSetter!.address, 'RECIPIENT()(address)'),
    feePool!.address,
    'fee jar recipient',
  );
  const observed = { block: run('cast', ['block-number', '--rpc-url', rpc]).stdout.trim() };
  return publishRevision(store, feesUnit, id, { ...candidate, observed }, { expected }).ref;
}
