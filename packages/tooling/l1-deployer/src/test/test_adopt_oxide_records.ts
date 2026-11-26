import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { OxideBridge, OxideDeployment } from '../bridge/bridges_file.js';
import { bridgeUnit } from '../bridge/bridge_receipt.js';
import { environmentChain } from '../lib/environment.js';
import { type CatalogRef, catalogPath, catalogPrefix, sha256 } from '../lib/s3_catalog_store.js';
import { parseRecord } from '../lib/unit_record.js';
import {
  type Chain,
  type RecordsBucket,
  type RecordsBundle,
  convertRecords,
  importRecords,
  requireRegistryLinks,
} from '../operations/adopt_oxide_records.js';

type Json = Record<string, unknown>;

const environment = 'v6-staging';
const chain = environmentChain(environment);
const address = (digit: string) => `0x${digit.repeat(40)}`;
const bytes32 = (digit: string) => `0x${digit.repeat(64)}`;
const proof = (digit: string) => ({
  blockNumber: '12204608',
  transactionHash: bytes32(digit),
  blockHash: bytes32('b'),
  codeHash: bytes32(digit),
});
const gadgets = {
  plainWithdrawalExecutor: address('1'),
  withdrawalSubsidy: address('2'),
  stablecoinWithdrawalExecutor: address('3'),
  stablecoinWithdrawalSubsidy: address('4'),
  fpcFunder: address('5'),
};
const gadgetProofs = { plainWithdrawalExecutor: '1', withdrawalSubsidy: '2', stablecoinWithdrawalExecutor: '3', stablecoinWithdrawalSubsidy: '4', fpcFunder: '5' };
const portal = '0xa9604F4C0f27937D9e8D2534308F104b8f625afd';
const underlying = `0x${'ab'.repeat(20)}`;

function encode(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
}

// Oxide's last revision of a bridge, with its seed, and the bridges file's listing of it.
function oxideBridge(overrides: Json = {}) {
  const seedBytes = encode({ seed: 'brg-dai-v1' });
  const seed = {
    path: catalogPath(environment, `deployments/seeds/bridges/brg-dai-v1/${sha256(seedBytes)}.json`),
    sha256: sha256(seedBytes),
  };
  const value: Json = {
    kind: 'bridge',
    id: 'brg-dai-v1',
    environment,
    stage: 'verified',
    anchorSha256: 'a'.repeat(64),
    previous: null,
    requires: {},
    workspace: `${environment}__brg-dai-v1`,
    sourceCommit: 'c'.repeat(40),
    seed,
    l1ChainId: chain.chainId,
    l1GenesisHash: chain.genesisHash,
    rollupVersion: '679261766',
    rollup: address('6'),
    portal,
    token: bytes32('7'),
    txAmountCap: '5166',
    teeRegistry: address('8'),
    portalFactory: address('9'),
    proverSubsidy: address('a'),
    firstProverProofSubmitter: address('b'),
    frozenNotesRefundVerifier: address('c'),
    frozenDepositsRefundVerifier: address('d'),
    unprocessedDepositRefundVerifier: address('e'),
    frozenNotesRefundVkSha256: '1'.repeat(64),
    frozenDepositsRefundVkSha256: '2'.repeat(64),
    unprocessedDepositRefundVkSha256: '3'.repeat(64),
    withdrawalPriceFeed: address('f'),
    ...gadgets,
    portalDeployment: proof('7'),
    peripheryDeployment: Object.fromEntries(Object.entries(gadgetProofs).map(([name, digit]) => [name, proof(digit)])),
    claimFpc: { beneficiary: bytes32('1'), classId: bytes32('2'), salt: bytes32('3'), passwordHash: bytes32('4') },
    ownerCalls: {
      setFlowPricing0: { address: gadgets.withdrawalSubsidy, transactions: [] },
      setProverSubsidy: { address: portal, transactions: [bytes32('5')] },
    },
    ...overrides,
  };
  const bytes = encode(value);
  const ref = {
    path: catalogPath(environment, `deployments/bridge/brg-dai-v1/${sha256(bytes)}.json`),
    sha256: sha256(bytes),
  };
  const exported: RecordsBundle = {
    format: 'zkmoney-oxide-records-export-v1',
    environment,
    catalogPrefix: catalogPrefix(environment),
    selection: { environment, oxideDeployment: 'dep-v1', bridgeFactory: 'bfc-v1', bridges: { dai: 'brg-dai-v1' } },
    pointers: { 'deployments/bridge/brg-dai-v1': ref },
    objects: {
      [ref.path]: { sha256: ref.sha256, base64: bytes.toString('base64') },
      [seed.path]: { sha256: seed.sha256, base64: seedBytes.toString('base64') },
    },
  };
  const listed: OxideBridge = {
    key: 'dai',
    bridgeId: 'brg-dai-v1',
    deployedAtBlock: '12204593',
    underlying,
    underlyingCodeHash: bytes32('c'),
    portal,
    portalCodeHash: bytes32('7'),
    l2Token: bytes32('7'),
    l2TokenImmutables: { maxNoteAmount: '5166' },
    proverSubsidy: address('a'),
    firstProverProofSubmitter: address('b'),
    frozenNotesRefundVerifier: address('c'),
    frozenDepositsRefundVerifier: address('d'),
    unprocessedDepositRefundVerifier: address('e'),
    frozenNotesRefundVkSha256: '1'.repeat(64),
    frozenDepositsRefundVkSha256: '2'.repeat(64),
    unprocessedDepositRefundVkSha256: '3'.repeat(64),
    published: { plainWithdrawalExecutor: gadgets.plainWithdrawalExecutor },
  };
  const deployment: OxideDeployment = {
    deploymentId: 'dep-v1',
    label: 'v6.0.0',
    chainId: chain.chainId,
    rollupVersion: '679261766',
    teeRegistry: address('8'),
    portalFactory: address('9'),
    portalOwner: address('9'),
    certManager: address('a'),
    nitroValidator: address('b'),
    pcr0: 'a'.repeat(96),
    enclaveUrl: 'https://enclave.example',
    bridges: { dai: listed },
  };
  return { exported, listed, deployment, ref };
}

// A chain whose contracts have the code hashes their deployment proofs record.
function liveChain(codeHashes: Record<string, string> = {}, calls: Record<string, string> = {}): Chain {
  const hashes: Record<string, string> = {
    [portal.toLowerCase()]: bytes32('7'),
    [underlying]: bytes32('c'),
    ...Object.fromEntries(Object.entries(gadgets).map(([name, at]) => [at, bytes32(gadgetProofs[name as keyof typeof gadgetProofs])])),
    ...codeHashes,
  };
  return {
    codeHash: at => hashes[at.toLowerCase()] ?? `0x${'0'.repeat(64)}`,
    call: (at, signature) => calls[`${at} ${signature}`] ?? address('0'),
  };
}

const bridgesFile = { url: 'https://oxide.example/bridges/releases.json', sha256: 'f'.repeat(64) };

test("convert gives each bridge a first revision in zk.money's format, with only the owner calls on its gadgets", () => {
  const { exported, deployment, ref } = oxideBridge();
  const converted = convertRecords(exported, deployment, bridgesFile, liveChain());
  const pointer = converted.pointers['deployments/bridge/brg-dai-v1']!;
  assert.notEqual(pointer.path, ref.path);
  assert.equal(converted.objects[ref.path], undefined);
  const value = parseRecord(
    bridgeUnit,
    JSON.parse(Buffer.from(converted.objects[pointer.path]!.base64, 'base64').toString()),
    environment,
    pointer,
  );
  assert.equal(value.previous, null);
  assert.deepEqual(value.requires, {});
  assert.equal(value.workspace, environment);
  assert.deepEqual(value.bridgesFile, { ...bridgesFile, deploymentId: 'dep-v1' });
  assert.deepEqual(Object.keys(value.ownerCalls ?? {}), ['setFlowPricing0']);
  assert.deepEqual(value.gadgetDeployment.fpcFunder, proof('5'));
  assert.equal(value.underlying, underlying);
});

test("convert refuses Oxide's record when the bridges file lists another address or code hash", () => {
  for (const [change, message] of [
    [{ portal: address('9') }, /another portal for brg-dai-v1/],
    [{ proverSubsidy: address('1') }, /another proverSubsidy/],
    [{ plainWithdrawalExecutor: address('7') }, /another plainWithdrawalExecutor/],
    [{ portalDeployment: proof('6') }, /another Portal code hash/],
  ] as const) {
    const { exported, deployment } = oxideBridge(change);
    assert.throws(() => convertRecords(exported, deployment, bridgesFile, liveChain()), message);
  }
});

test('convert refuses when the chain has other code than the records and the bridges file name', () => {
  const { exported, deployment } = oxideBridge();
  for (const [hashes, message] of [
    [{ [portal.toLowerCase()]: bytes32('6') }, /Portal of brg-dai-v1 at .* has code/],
    [{ [underlying]: bytes32('6') }, /underlying token of brg-dai-v1/],
    [{ [gadgets.stablecoinWithdrawalSubsidy]: bytes32('6') }, /stablecoinWithdrawalSubsidy of brg-dai-v1/],
    [{ [gadgets.fpcFunder]: `0x${'0'.repeat(64)}` }, /fpcFunder of brg-dai-v1 at .* has no code/],
  ] as const) {
    assert.throws(() => convertRecords(exported, deployment, bridgesFile, liveChain(hashes)), message);
  }
});

test("convert refuses when the NameRegistry links another controller or resolver than the name-core's", () => {
  const registry = address('3');
  const accounts = { contracts: { nameRegistry: registry } };
  const nameCore = { id: 'nc-v1', contracts: { registrationController: address('4'), resolver: address('5') } };
  const links = (controller: string, resolver: string) =>
    liveChain({}, {
      [`${registry} registrationController()(address)`]: controller,
      [`${registry} resolver()(address)`]: resolver,
    });
  requireRegistryLinks(accounts, nameCore, links(address('4'), address('5')));
  assert.throws(() => requireRegistryLinks(accounts, nameCore, links(address('6'), address('5'))), /registrationController/);
  assert.throws(() => requireRegistryLinks(accounts, nameCore, links(address('4'), address('6'))), /resolver/);
});

function memoryBucket(existing: Record<string, Buffer> = {}, appearing: string[] = []) {
  const objects = new Map(Object.entries(existing));
  const bucket: RecordsBucket = {
    exists: key => objects.has(key),
    create: (key, bytes) => {
      if (objects.has(key) || appearing.includes(key)) return false;
      objects.set(key, bytes);
      return true;
    },
    read: key => objects.get(key)!,
  };
  return { objects, bucket };
}

function converted(): RecordsBundle {
  const bytes = encode({ record: 1 });
  const ref: CatalogRef = {
    path: catalogPath(environment, `deployments/channel/chn-v1/${sha256(bytes)}.json`),
    sha256: sha256(bytes),
  };
  return {
    format: 'zkmoney-oxide-records-import-v1',
    environment,
    catalogPrefix: catalogPrefix(environment),
    selection: {},
    pointers: { 'deployments/channel/chn-v1': ref },
    objects: { [ref.path]: { sha256: ref.sha256, base64: bytes.toString('base64') } },
  };
}

test('import writes the objects, then the pointers, and reads each back', () => {
  const { objects, bucket } = memoryBucket();
  assert.deepEqual(importRecords(converted(), bucket), { objects: 1, pointers: 1 });
  const pointer = objects.get(catalogPath(environment, 'deployments/channel/chn-v1/current.json'))!;
  assert.deepEqual(JSON.parse(pointer.toString()), converted().pointers['deployments/channel/chn-v1']);
});

test('import refuses to overwrite: it writes nothing when the bucket has a key, and stops when one appears', () => {
  const pointerKey = catalogPath(environment, 'deployments/channel/chn-v1/current.json');
  const present = memoryBucket({ [pointerKey]: Buffer.from('{}') });
  assert.throws(() => importRecords(converted(), present.bucket), /already has 1 of these keys, so nothing was written/);
  assert.equal(present.objects.size, 1);
  const raced = memoryBucket({}, [pointerKey]);
  assert.throws(() => importRecords(converted(), raced.bucket), /appeared during the import; it stopped after 1 of 2 keys/);
  assert.equal(raced.objects.has(pointerKey), false);
});
