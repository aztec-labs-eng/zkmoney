import assert from 'node:assert/strict';
import { test } from 'node:test';

import { localTag, parseLocalRootArgs } from '../deployment/run_local_root.js';
import { parseNameCoreSeedDocument } from '../names/name_core.js';
import { claimFpcSeed, relaySeed } from './fixtures.js';

const sandboxFee = '4250000000000000000';
const sandboxMin = '150000000000000000';
const files = ['out', 'local-bridges.json', 'local-relay.json', 'local-claim-fpc.json'];

test('run_local_root takes the bridges, the relay seed and the ClaimFPC seed, and the name-core terms as overrides', () => {
  assert.deepEqual(parseLocalRootArgs(files), {
    directory: 'out',
    bridgesFile: 'local-bridges.json',
    relayFile: 'local-relay.json',
    claimFpcFile: 'local-claim-fpc.json',
    overrides: {},
  });
  assert.deepEqual(
    parseLocalRootArgs([...files, '--registration-fee', sandboxFee, '--registration-min', sandboxMin]).overrides,
    { registrationFee: sandboxFee, registrationMin: sandboxMin },
  );
  for (const args of [
    ['out'],
    ['out', '--registration-fee', '1'],
    // The seeds are required: the fees of the root fund the ClaimFPC, and its relay balance in the vault.
    ...[1, 2, 3].flatMap(count => [files.slice(0, count), [...files.slice(0, count), '--registration-fee', '1']]),
    [...files, '--registration-fee'],
    [...files, '--registration-fee', '1', '--registration-fee', '2'],
    [...files, '--earned-tag-fee', '1'],
  ]) {
    assert.throws(() => parseLocalRootArgs(args), /usage: run_local_root/);
  }
  assert.throws(() => parseLocalRootArgs([...files, '--registration-min', '0']), /must be positive/);
  assert.throws(() => parseLocalRootArgs([...files, '--registration-fee', '1.5']), /registrationFee/);
});

test('a local root keeps its tag, and each relay deployment, ClaimFPC and set of overrides gets its own', () => {
  const bytes = Buffer.from('{"bridges":{}}');
  const genesis = `0x${'ab'.repeat(32)}`;
  const tag = (relay = relaySeed, claimFpc = claimFpcSeed, overrides = {}) =>
    localTag(bytes, genesis, relay, claimFpc, overrides);
  assert.equal(tag(), tag());
  assert.match(tag(), /^[0-9a-f]{8}$/);
  const tags = [
    tag(),
    // The vault is fixed for a fees ID, so another relay deployment is another set of units.
    tag({ ...relaySeed, vault: { ...relaySeed.vault, address: relaySeed.executor.address } }),
    // The domain owner of the ClaimFPC is that of the NameRegistry, which is fixed for an accounts ID.
    tag(relaySeed, { ...claimFpcSeed, domainOwnerPubKey: `0x04${'1'.repeat(128)}` }),
    tag(relaySeed, claimFpcSeed, { registrationFee: sandboxFee }),
    tag(relaySeed, claimFpcSeed, { registrationFee: sandboxFee, registrationMin: sandboxMin }),
  ];
  assert.equal(new Set(tags).size, tags.length);
});

test('only a local name-core seed may set a registration minimum at or below its fee', () => {
  const deployment = {
    feeTokenAddress: `0x${'11'.repeat(20)}`,
    feeTokenCodeHash: `0x${'22'.repeat(32)}`,
    registrationMin: sandboxMin,
    registrationFee: sandboxFee,
    sweepFees: { registration: { dai: { sweepTip: '0', beneficiaryFee: '0' } } },
  };
  assert.throws(() => parseNameCoreSeedDocument({ deployment }), /does not deposit an amount into the Portal/);
  assert.equal(parseNameCoreSeedDocument({ deployment }, { local: true }).registrationMin, sandboxMin);
  assert.throws(
    () => parseNameCoreSeedDocument({ deployment: { ...deployment, registrationMin: '0' } }, { local: true }),
    /must be positive/,
  );
});
