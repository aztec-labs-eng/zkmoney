import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';

import { parseClaimFpc, readClaimFpcSeed } from '../bridge/claim_fpc_seed.js';
import { claimFpcPasswordHash, claimFpcSalt, deriveClaimFpcAddress } from '../bridge/derive_claim_fpc_address.js';
import { parseFeesSeed } from '../fees/fees.js';
import { contractPins, environmentsDirectory } from '../lib/commands.js';
import { deployTargets, targetDocument } from '../lib/targets.js';

// The ClaimFPCs of the class below, from the live v6-prod app manifest. Each seed keeps the salt and password hash of
// its bridge's, so a ClaimFPC of the pinned class takes the same password at another address.
const V6_PROD_LIVE_CLASS = '0x283d2bc372c29215bd0473948a6e4cad92078d685a9a1236be69968734d02a3b';
const V6_PROD_LIVE_CLAIM_FPCS = {
  'brg-dai-v6': '0x15cd6b14759b315baf74cd8f5934fa951ad9a2336e2968038835e84e1261612b',
  'brg-steakusdc-v6': '0x25626611b47f760b9dfe81647ed35ac455e8c19c380def9d1527128d2d4bd365',
  'brg-susds-v6': '0x2474c467e9e903c372395fdcb6d3ad31b1f20b98e9dbd4f27497acdbcaeca643',
};

test('the v6-prod ClaimFPC seeds keep the salt and password hash of the live ClaimFPCs', async () => {
  for (const [bridgeId, address] of Object.entries(V6_PROD_LIVE_CLAIM_FPCS)) {
    const seed = readClaimFpcSeed('v6-prod', bridgeId);
    assert.equal(await deriveClaimFpcAddress({ ...seed, classId: V6_PROD_LIVE_CLASS }), address, bridgeId);
  }
});

// The L2 deploy places a ClaimFPC of the pinned class at the address that the manifest names, so a seed of another
// class names an address that it refuses. A deployment is composed only with fees that fund the ClaimFPC of one of its
// bridges.
test('the ClaimFPC seeds of every environment that main deploys name the pinned class, and its fees fund one', () => {
  const pins = JSON.parse(readFileSync(contractPins, 'utf8'));
  const pinned = pins.claim_fpc.artifacts['claim_fpc-ClaimFPC.json'].classId;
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
    const claimFpcs = seeds(environment, 'claim-fpcs').map(({ name, value }) => {
      const claimFpc = parseClaimFpc(value);
      assert.equal(claimFpc.classId, pinned, name);
      return claimFpc;
    });
    for (const { name, value } of seeds(environment, 'fees')) {
      const funded = parseClaimFpc(parseFeesSeed(value).claimFpc);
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

test('ClaimFPC password hash matches the wallet team pin', async () => {
  // zkmoney web-wallet claim-fpc.test.ts pins this pair against a deployed contract's stored hash.
  assert.equal(
    await claimFpcPasswordHash('spike-password-do-not-ship'),
    '0x175f163047d921f09550e454fb6c604b232bab71fd827240e5962292ed6f624a',
  );
  assert.notEqual(await claimFpcPasswordHash('a'), await claimFpcPasswordHash('ab'));
});

test('ClaimFPC password must fit a str<31> of printable ASCII', async () => {
  await claimFpcPasswordHash('x'.repeat(31));
  for (const password of ['', 'x'.repeat(32), 'pässword', 'line\nbreak']) {
    await assert.rejects(claimFpcPasswordHash(password), /1 to 31 printable ASCII/);
  }
});
