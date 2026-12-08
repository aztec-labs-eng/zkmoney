import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { localTag, parseLocalRootArgs } from '../deployment/run_local_root.js';
import { parseNameCoreSeedDocument } from '../names/name_core.js';

const sandboxFee = '4250000000000000000';
const sandboxMin = '150000000000000000';
const domainOwner = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

test('run_local_root takes the name-core terms and the domain owner as optional overrides', () => {
  assert.deepEqual(parseLocalRootArgs(['out', 'local-bridges.json']), {
    directory: 'out',
    bridgesFile: 'local-bridges.json',
    overrides: {},
  });
  assert.deepEqual(
    parseLocalRootArgs([
      'out',
      'local-bridges.json',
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
    ['out', 'local-bridges.json', '--registration-fee'],
    ['out', 'local-bridges.json', '--registration-fee', '1', '--registration-fee', '2'],
    ['out', 'local-bridges.json', '--earned-tag-fee', '1'],
  ]) {
    assert.throws(() => parseLocalRootArgs(args), /usage: run_local_root/);
  }
  assert.throws(() => parseLocalRootArgs(['out', 'b.json', '--registration-min', '0']), /must be positive/);
  assert.throws(() => parseLocalRootArgs(['out', 'b.json', '--registration-fee', '1.5']), /registrationFee/);
  assert.throws(() => parseLocalRootArgs(['out', 'b.json', '--domain-owner', '0x1234']), /domain owner/);
  assert.throws(() => parseLocalRootArgs(['out', 'b.json', '--domain-owner', `0x${'0'.repeat(40)}`]), /zero address/);
});

test('a local root without overrides keeps its tag, and each set of overrides gets its own', () => {
  const bytes = Buffer.from('{"bridges":{}}');
  const genesis = `0x${'ab'.repeat(32)}`;
  const plain = createHash('sha256').update(bytes).update(genesis).digest('hex').slice(0, 8);
  assert.equal(localTag(bytes, genesis, {}), plain);
  const sandbox = localTag(bytes, genesis, { registrationFee: sandboxFee, registrationMin: sandboxMin });
  assert.notEqual(sandbox, plain);
  assert.notEqual(localTag(bytes, genesis, { domainOwner }), sandbox);
});

test('only a local name-core seed may set a registration minimum at or below its fee', () => {
  const deployment = {
    feeTokenAddress: `0x${'11'.repeat(20)}`,
    feeTokenCodeHash: `0x${'22'.repeat(32)}`,
    registrationMin: sandboxMin,
    registrationFee: sandboxFee,
    sweepGasCeilings: { deposit: '278000', registration: '855000', add_passkey: '820000' },
    sweepFees: { registration: { dai: { sweepTip: '1', beneficiaryFee: '0' } } },
    depositConfigs: { dai: { targetRelayerProfit: '0', maxSubsidyPerOperation: '0', minCreditedAmount: '0' } },
  };
  assert.throws(() => parseNameCoreSeedDocument({ deployment }), /does not deposit an amount into the Portal/);
  assert.equal(parseNameCoreSeedDocument({ deployment }, { local: true }).registrationMin, sandboxMin);
  assert.throws(
    () => parseNameCoreSeedDocument({ deployment: { ...deployment, registrationMin: '0' } }, { local: true }),
    /must be positive/,
  );
});
