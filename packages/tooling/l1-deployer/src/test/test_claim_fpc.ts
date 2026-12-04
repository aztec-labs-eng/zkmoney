import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readClaimFpcSeed } from '../bridge/claim_fpc_seed.js';
import { claimFpcPasswordHash, claimFpcSalt, deriveClaimFpcAddress } from '../bridge/derive_claim_fpc_address.js';

// The ClaimFPCs that prod's FPC funders pay, from the live v6-prod app manifest. A seed that derives another address
// would make the next prod root deploy new funders and the next contracts deploy a new ClaimFPC.
const V6_PROD_CLAIM_FPCS = {
  'brg-dai-v6': '0x15cd6b14759b315baf74cd8f5934fa951ad9a2336e2968038835e84e1261612b',
  'brg-steakusdc-v6': '0x25626611b47f760b9dfe81647ed35ac455e8c19c380def9d1527128d2d4bd365',
  'brg-susds-v6': '0x2474c467e9e903c372395fdcb6d3ad31b1f20b98e9dbd4f27497acdbcaeca643',
};

test('the v6-prod ClaimFPC seeds derive the addresses the live funders pay', async () => {
  for (const [bridgeId, address] of Object.entries(V6_PROD_CLAIM_FPCS)) {
    assert.equal(await deriveClaimFpcAddress(readClaimFpcSeed('v6-prod', bridgeId)), address, bridgeId);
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
