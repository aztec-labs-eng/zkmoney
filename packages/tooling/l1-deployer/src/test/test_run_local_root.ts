import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { localTag, parseLocalRootArgs } from '../deployment/run_local_root.js';
import { parseNameCoreSeedDocument } from '../names/name_core.js';
import { relaySeed } from './fixtures.js';

const sandboxFee = '4250000000000000000';
const sandboxMin = '150000000000000000';
const domainOwner = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

test('run_local_root takes the bridges, the relay seed, and the name-core terms and domain owner as overrides', () => {
  assert.deepEqual(parseLocalRootArgs(['out', 'local-bridges.json', 'local-relay.json']), {
    directory: 'out',
    bridgesFile: 'local-bridges.json',
    relayFile: 'local-relay.json',
    overrides: {},
  });
  assert.deepEqual(
    parseLocalRootArgs([
      'out',
      'local-bridges.json',
      'local-relay.json',
      '--registration-fee',
      sandboxFee,
      '--registration-min',
      sandboxMin,
      '--domain-owner',
      domainOwner,
    ]).overrides,
    { registrationFee: sandboxFee, registrationMin: sandboxMin, domainOwner: domainOwner.toLowerCase() },
  );
  for (const args of [
    ['out'],
    ['out', '--registration-fee', '1'],
    // The relay seed is required: the fees of the root fund a relay balance in its vault.
    ['out', 'local-bridges.json'],
    ['out', 'local-bridges.json', '--registration-fee', '1'],
    ['out', 'local-bridges.json', 'local-relay.json', '--registration-fee'],
    ['out', 'local-bridges.json', 'local-relay.json', '--registration-fee', '1', '--registration-fee', '2'],
    ['out', 'local-bridges.json', 'local-relay.json', '--earned-tag-fee', '1'],
  ]) {
    assert.throws(() => parseLocalRootArgs(args), /usage: run_local_root/);
  }
  const files = ['out', 'b.json', 'r.json'];
  assert.throws(() => parseLocalRootArgs([...files, '--registration-min', '0']), /must be positive/);
  assert.throws(() => parseLocalRootArgs([...files, '--registration-fee', '1.5']), /registrationFee/);
  assert.throws(() => parseLocalRootArgs([...files, '--domain-owner', '0x1234']), /domain owner/);
  assert.throws(() => parseLocalRootArgs([...files, '--domain-owner', `0x${'0'.repeat(40)}`]), /zero address/);
});

test('a local root keeps its tag, and each relay deployment and each set of overrides gets its own', () => {
  const bytes = Buffer.from('{"bridges":{}}');
  const genesis = `0x${'ab'.repeat(32)}`;
  const inputs = createHash('sha256').update(bytes).update(genesis).update(JSON.stringify(relaySeed));
  const plain = inputs.digest('hex').slice(0, 8);
  assert.equal(localTag(bytes, genesis, relaySeed, {}), plain);
  // The vault is fixed for a fees ID, so another relay deployment is another set of units.
  const moved = { ...relaySeed, vault: { ...relaySeed.vault, address: relaySeed.executor.address } };
  assert.notEqual(localTag(bytes, genesis, moved, {}), plain);
  const sandbox = localTag(bytes, genesis, relaySeed, { registrationFee: sandboxFee, registrationMin: sandboxMin });
  assert.notEqual(sandbox, plain);
  assert.notEqual(localTag(bytes, genesis, relaySeed, { domainOwner }), sandbox);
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
