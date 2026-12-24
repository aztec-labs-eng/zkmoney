import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { privateKeyToAccount } from 'viem/accounts';

import { parseClaimFpcSeed } from '../bridge/claim_fpc_seed.js';
import { type ClaimFpcContracts, claimFpcDeriver, claimFpcSalt } from '../bridge/derive_claim_fpc_address.js';
import { parseFeesSeed } from '../fees/fees.js';
import { contractPins, environmentsDirectory } from '../lib/commands.js';
import { deployTargets, targetDocument } from '../lib/targets.js';
import { claimFpcSeed, domainOwner, hex } from './fixtures.js';

const pinnedClass = JSON.parse(readFileSync(contractPins, 'utf8')).claim_fpc.artifacts['claim_fpc-ClaimFPC.json']
  .classId as string;

// The L2 deploy places a ClaimFPC of the pinned class, with the recipient and deadline of its target, at the address that
// the manifest names. So a seed that differs names an address that the deploy refuses. A deployment is composed only with
// fees that fund the ClaimFPC of one of its bridges.
test('the ClaimFPC seeds of every environment that main deploys match the pinned class and their target, and its fees fund one', () => {
  const environments = deployTargets()
    .map(target => target.oxideEnvironment)
    .filter(environment => {
      const periphery = targetDocument(environment)!.oxidePeriphery as { ciAllowedRefs: string[] };
      return periphery.ciAllowedRefs.includes('refs/heads/main');
    });
  assert.ok(environments.includes('v6-prod'));
  const seeds = (environment: string, kind: string) => {
    const directory = path.join(environmentsDirectory(), 'deployments/seeds', environment, kind);
    return readdirSync(directory).map(file => ({
      name: `${environment}/${kind}/${file}`,
      value: JSON.parse(readFileSync(path.join(directory, file), 'utf8')),
    }));
  };
  for (const environment of environments) {
    const target = targetDocument(environment)!;
    const claimFpcs = seeds(environment, 'claim-fpcs').map(({ name, value }) => {
      const claimFpc = parseClaimFpcSeed(value);
      assert.equal(claimFpc.classId, pinnedClass, name);
      assert.equal(claimFpc.namePortalRecipient, target.claimFpcNamePortalRecipient, name);
      assert.equal(claimFpc.migrationClaimDeadline, target.claimFpcMigrationClaimDeadline, name);
      return claimFpc;
    });
    for (const { name, value } of seeds(environment, 'fees')) {
      const funded = parseFeesSeed(value).claimFpc;
      assert.ok(
        claimFpcs.some(claimFpc => isDeepStrictEqual(claimFpc, funded)),
        `${name} funds the ClaimFPC of no bridge`,
      );
    }
  }
});

test('ClaimFPC salt is stable for a bridge and changes with its environment or ID', () => {
  const salt = claimFpcSalt('dev', 'brg-v1');
  assert.match(salt, /^0x[0-9a-f]{64}$/);
  assert.equal(salt, '0x26e597b2ddd7b5a0eb498a173e962fcc10c339b3b8251b408f03fcf0968683f0');
  assert.equal(salt, claimFpcSalt('dev', 'brg-v1'));
  assert.notEqual(salt, claimFpcSalt('dev', 'brg-v2'));
  assert.notEqual(salt, claimFpcSalt('staging', 'brg-v1'));
});

test('a ClaimFPC seed holds exactly what no contract of the root gives', () => {
  assert.deepEqual(parseClaimFpcSeed(claimFpcSeed), claimFpcSeed);
  const { domainOwnerPubKey: _key, ...withoutKey } = claimFpcSeed;
  const cases: [Record<string, unknown>, RegExp][] = [
    [withoutKey, /claimFpc must contain exactly .*domainOwnerPubKey/],
    [{ ...claimFpcSeed, configHash: hex('1', 64) }, /claimFpc must contain exactly/],
    [{ ...claimFpcSeed, classId: hex('0', 64) }, /classId must be nonzero/],
    // A compressed key, and an address.
    [{ ...claimFpcSeed, domainOwnerPubKey: `0x02${'1'.repeat(64)}` }, /domainOwnerPubKey/],
    [{ ...claimFpcSeed, domainOwnerPubKey: domainOwner }, /domainOwnerPubKey/],
    [{ ...claimFpcSeed, namePortalRecipient: hex('0', 64) }, /namePortalRecipient must be nonzero/],
    // Milliseconds.
    [{ ...claimFpcSeed, migrationClaimDeadline: '1794082763000' }, /migrationClaimDeadline/],
    [{ ...claimFpcSeed, migrationClaimDeadline: '4294967296' }, /must be an L1 timestamp in seconds/],
  ];
  for (const [seed, error] of cases) assert.throws(() => parseClaimFpcSeed(seed), error);
});

const contracts: ClaimFpcContracts = {
  nameRegistry: hex('1', 40),
  accountFactory: hex('2', 40),
  accountImplementation: hex('3', 40),
  namePortal: hex('4', 40),
  registrationSIPAFactory: hex('5', 40),
  relayLedger: `0x0${'6'.repeat(63)}`,
};
const seed = { ...claimFpcSeed, classId: pinnedClass };
const derive = (root: Partial<Parameters<typeof claimFpcDeriver>[0]> = {}, of = seed) =>
  claimFpcDeriver({ chainId: 1, domainOwner, contracts, ...root })(of);

test('the address of a ClaimFPC follows its salt, its config and every contract that the config names', async () => {
  const { address, configHash } = await derive();
  assert.deepEqual(await derive(), { address, configHash });
  const moved = [
    ...Object.keys(contracts).map(name =>
      derive({
        contracts: { ...contracts, [name]: name === 'relayLedger' ? `0x0${'7'.repeat(63)}` : hex('7', 40) },
      }),
    ),
    // The chain is part of the domain that the domain owner signs NameClaims for.
    derive({ chainId: 11155111 }),
    derive({}, { ...seed, namePortalRecipient: `0x0${'8'.repeat(63)}` }),
    derive({}, { ...seed, migrationClaimDeadline: '1794082763' }),
  ];
  const others = await Promise.all(moved);
  assert.equal(new Set([configHash, ...others.map(other => other.configHash)]).size, others.length + 1);
  assert.equal(new Set([address, ...others.map(other => other.address)]).size, others.length + 1);
  // The salt is part of the address, not of the config.
  const salted = await derive({}, { ...seed, salt: `0x0${'9'.repeat(63)}` });
  assert.equal(salted.configHash, configHash);
  assert.notEqual(salted.address, address);
});

test('before the contracts are known, every ClaimFPC has the same placeholder address and no config', async () => {
  const placeholder = await derive({ contracts: undefined });
  assert.equal(placeholder.configHash, null);
  assert.deepEqual(await derive({ contracts: undefined }, { ...seed, salt: hex('1', 64) }), placeholder);
  assert.notEqual((await derive()).address, placeholder.address);
});

test('a ClaimFPC of another class than the pinned one, or of a key that is not the domain owner, stops the run', async () => {
  await assert.rejects(
    derive({}, { ...seed, classId: hex('1', 64) }),
    /is not the class 0x[0-9a-f]{64} of the ClaimFPC/,
  );
  const { publicKey } = privateKeyToAccount(hex('1', 64) as `0x${string}`);
  for (const known of [contracts, undefined]) {
    await assert.rejects(
      derive({ contracts: known }, { ...seed, domainOwnerPubKey: publicKey }),
      /domainOwnerPubKey is not the public key of the domain owner/,
    );
  }
});
