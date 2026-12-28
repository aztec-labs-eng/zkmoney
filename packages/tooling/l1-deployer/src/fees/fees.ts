import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { type Hex, keccak256 } from 'viem';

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
import { create2Address, initcode } from '../lib/l1_artifact.js';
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
import { type UnitResult, liveDeploymentProof, unitResource } from '../lib/unit_result.js';
import { liveCall, liveCodeHash } from '../names/common.js';
import { type RelaySeed, parseRelaySeed, readRelaySeed } from './relay_seed.js';

type Json = Record<string, unknown>;

// The fee converter: the Uniswap TJAR factory, the Chainlink ETH/USD feed that its setter reads, and the value of one
// release, in USD with 18 decimals.
export type FeeConverterSeed = {
  factoryAddress: string;
  factoryCodeHash: string;
  ethUsdFeedAddress: string;
  ethUsdFeedCodeHash: string;
  targetUsd: string;
};

// The fees of a deployment: the fee converter, whose jar sells the fees for the rollup's fee asset, and the FeeSplitter
// that the sales pay.
export type FeesSeed = {
  rollupVersion: string;
  // The ClaimFPC that the fee splitter funds, as the `claim-fpcs` seed of its bridge gives it.
  claimFpc: ClaimFpcSeed;
  feeAsset: { address: string; codeHash: string };
  // The part that becomes the ClaimFPC's relay balance, in basis points. The rest becomes its fee juice.
  relayBps: string;
  converter: FeeConverterSeed;
};

const seedFields = ['rollupVersion', 'claimFpc', 'feeAsset', 'relayBps', 'converter'] as const;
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

export function parseFeesSeed(value: unknown): FeesSeed {
  const seed = exactRecord(value, seedFields, 'fees seed');
  const feeAsset = exactRecord(seed.feeAsset, ['address', 'codeHash'], 'fees feeAsset');
  const relayBps = uintField(seed.relayBps, 'fees relayBps', 16);
  requireValue(relayBps <= 10_000n, 'fees relayBps must be at most 10000');
  const converter = exactRecord(seed.converter, converterFields, 'fees converter');
  requireValue(
    uintField(converter.targetUsd, 'fees converter targetUsd', 256) > 0n,
    'fees converter targetUsd must be nonzero',
  );
  return {
    rollupVersion: stringField(seed.rollupVersion, 'fees rollup version', rollupVersionPattern),
    claimFpc: parseClaimFpcSeed(seed.claimFpc),
    feeAsset: {
      address: stringField(feeAsset.address, 'fees feeAsset address', address).toLowerCase(),
      codeHash: stringField(feeAsset.codeHash, 'fees feeAsset codeHash', bytes32),
    },
    relayBps: relayBps.toString(),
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

const feesContracts = ['feeJarThresholdSetter', 'feeSplitter'];

export type FeesBody = Json & {
  sourceCommit: string;
  l1ChainId: number;
  l1GenesisHash: string;
  rollupVersion: string;
  rollup: string;
  // The Portal owner, which signed the factory call that created the jar.
  portalOwner: string;
  // The L2 address of the ClaimFPC that the fee splitter funds.
  fpcBeneficiary: string;
  seed: FeesSeed;
  seedSha256: string;
  // aztec-relay's deployment, which the root verified, and the SHA-256 of its seed.
  relay: RelaySeed;
  relaySeedSha256: string;
  contracts: Record<string, FeatureContract>;
  // The jar that the factory created, which the forwarding tables pay, and its ExchangeReleaser.
  jar: string;
  releaser: string;
};
export type FeesRecord = UnitRecord<FeesBody>;

// The fees of a deployment. The fee splitter pays one ClaimFPC, the setter one fee splitter, and the jar one setter. So
// a revision with another ClaimFPC, ratio or converter has a new jar, which the forwarding table then pays.
export const feesUnit: UnitSpec<FeesBody> = {
  kind: 'fees',
  stages: ['deployed'],
  anchoredBy: [],
  fixed: body => ({
    l1ChainId: body.l1ChainId,
    l1GenesisHash: body.l1GenesisHash,
    rollupVersion: body.rollupVersion,
    rollup: body.rollup.toLowerCase(),
    portalOwner: body.portalOwner.toLowerCase(),
  }),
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
      portalOwner: stringField(r.portalOwner, 'fees Portal owner', address),
      fpcBeneficiary: stringField(r.fpcBeneficiary, 'fees FPC beneficiary', bytes32),
      seed,
      seedSha256: stringField(r.seedSha256, 'fees seed SHA-256', hex64),
      relay: parseRelaySeed(r.relay),
      relaySeedSha256: stringField(r.relaySeedSha256, 'fees relay seed SHA-256', hex64),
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

// The root variables and evidence of one fees ID, with the relay deployment of its relay seed. `deriveClaimFpc` gives
// the address of the seed's ClaimFPC. The addresses of the fee splitter, the setter and the jar follow from it.
export async function feesInputs(
  environment: string,
  id: string,
  common: RootCommon,
  store: Store,
  deriveClaimFpc: DeriveClaimFpc,
) {
  const { seed, sha256: seedSha256 } = readFeesSeed(environment, id);
  const { seed: relay, sha256: relaySeedSha256 } = readRelaySeed(environment, id);
  const { converter } = seed;
  requireValue(seed.rollupVersion === common.rollupVersion, `fees ${id} serve another L2`);
  const { address: fpcBeneficiary } = await deriveClaimFpc(seed.claimFpc);
  const rpc = l1Rpc();
  const cast = (args: string[]) => run('cast', [...args, '--rpc-url', rpc]).stdout.trim();
  requireValue(
    cast(['call', common.rollup, 'getFeeAsset()(address)']).toLowerCase() === seed.feeAsset.address,
    `fees ${id} sell for another token than the rollup's fee asset`,
  );
  const mixer = etherplanMixer(environment, 'fees', id);
  const { portalOwner } = common;
  const deployedAt = (artifact: string, args: unknown[]) =>
    create2Address(mixer, initcode(artifact, args)).toLowerCase();
  const feeSplitter = deployedAt('FeeSplitter.sol/FeeSplitter.json', [
    relay.vault.address,
    fpcBeneficiary,
    BigInt(seed.relayBps),
  ]);
  const thresholdSetter = deployedAt('TokenJarThresholdSetter.sol/TokenJarThresholdSetter.json', [
    common.registryAddress,
    BigInt(common.rollupVersion),
    converter.ethUsdFeedAddress,
    feeSplitter,
    BigInt(converter.targetUsd),
  ]);
  // The factory scopes the salt to its caller, the Portal owner.
  const salt = keccak256(thresholdSetter as Hex);
  const jar = stringField(
    cast(['call', converter.factoryAddress, 'predictJar(address,bytes32)(address)', portalOwner, salt]),
    'predicted fee jar',
    address,
  ).toLowerCase();
  // Before the jar exists, the factory call simulated from the Portal owner gives its releaser.
  const releaser = stringField(
    cast(['code', jar]) === '0x'
      ? cast([
          'call',
          converter.factoryAddress,
          'deploy(address,address,uint256,address,address,bytes32)(address,address)',
          seed.feeAsset.address,
          feeSplitter,
          closedThreshold,
          feeJarOwner,
          thresholdSetter,
          salt,
          '--from',
          portalOwner,
        ]).split('\n')[1]
      : cast(['call', jar, 'releaser()(address)']),
    'fee jar releaser',
    address,
  ).toLowerCase();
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
      portalOwner,
    } as FeesBody,
    {},
  );
  return {
    id,
    relay,
    fpcBeneficiary,
    variables: {
      mixer,
      rollup: common.rollup,
      fundedFpcBeneficiary: fpcBeneficiary,
      feeAssetAddress: seed.feeAsset.address,
      feeAssetCodeHash: seed.feeAsset.codeHash,
      relayBps: seed.relayBps,
      relayVaultAddress: relay.vault.address,
      relayVaultCodeHash: relay.vault.codeHash,
      relayExecutorAddress: relay.executor.address,
      relayExecutorCodeHash: relay.executor.codeHash,
      oxideWithdrawerAddress: relay.oxideWithdrawer.address,
      oxideWithdrawerCodeHash: relay.oxideWithdrawer.codeHash,
      relayLedger: relay.ledger,
      feeJarFactoryAddress: converter.factoryAddress,
      feeJarFactoryCodeHash: converter.factoryCodeHash,
      ethUsdFeedAddress: converter.ethUsdFeedAddress,
      ethUsdFeedCodeHash: converter.ethUsdFeedCodeHash,
      feeJarTargetUsd: converter.targetUsd,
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
      portalOwner,
      fpcBeneficiary,
      jar,
      releaser,
      thresholdSetter,
    },
  };
}

function requireLive(actual: string, expected: string, name: string): void {
  requireValue(actual.toLowerCase() === expected.toLowerCase(), `${name} differs: ${actual}`);
}

// Publishes the fees of the completed root. `evidence` is the fees evidence of prepare_root_inputs, and `unit` is the
// result of the fees module. A rerun that verifies the same contracts, jar and relay deployment publishes nothing.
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
  const { seed, sha256: seedSha256 } = readFeesSeed(environment, id);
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
  const { feeSplitter, feeJarThresholdSetter } = contracts;
  requireValue(
    feeSplitter && feeJarThresholdSetter,
    `the root result lacks a fees contract of ${feesContracts.join(', ')}`,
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
    portalOwner: stringField(evidence.portalOwner, 'fees Portal owner', address),
    fpcBeneficiary,
    seed,
    seedSha256,
    relay,
    relaySeedSha256,
    contracts,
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
  requireLive(liveCall(rpc, feeSplitter.address, 'FPC()(bytes32)'), fpcBeneficiary, 'fee splitter FPC');
  requireLive(liveCall(rpc, feeSplitter.address, 'RELAY_VAULT()(address)'), relay.vault.address, 'fee splitter vault');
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
    feeSplitter.address,
    'fee jar recipient',
  );
  const observed = { block: run('cast', ['block-number', '--rpc-url', rpc]).stdout.trim() };
  const { ref } = publishRevision(store, feesUnit, id, { ...candidate, observed }, { expected });
  if (current && current.record.jar !== jar) {
    const { jar: earlierJar, contracts: earlier, fpcBeneficiary: earlierFpc } = current.record;
    // Withdrawals that wallets built before this run still pay the earlier jar.
    console.error(
      `fees ${id} moved from jar ${earlierJar} to ${jar}. Convert the earlier jar and call split() on its FeeSplitter ${
        earlier.feeSplitter!.address
      }: what they hold funds only the ClaimFPC ${earlierFpc}`,
    );
  }
  return ref;
}
