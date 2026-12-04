import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { keystoreFields, parseArguments } from '../operations/common.js';

const outRoot = path.join(import.meta.dirname, '../../out');
mkdirSync(outRoot, { recursive: true });
const directory = mkdtempSync(path.join(outRoot, 'test-operations-'));
const config = path.join(directory, 'config.json');
writeFileSync(config, '{}');
after(() => rmSync(directory, { recursive: true, force: true }));

test('an operation signs with an environment keystore entry', () => {
  assert.deepEqual(keystoreFields('NAME_OWNER_KEYSTORE'), {
    keystore: 'NAME_OWNER_KEYSTORE_JSON',
    password: 'NAME_OWNER_KEYSTORE_PASSWORD',
  });
  const options = parseArguments([config, directory, '--write', '--keystore', 'NAME_OWNER_KEYSTORE'], 'test');
  assert.equal(options.keystore, 'NAME_OWNER_KEYSTORE');
  assert.equal(options.write, true);
});

test('an operation refuses a key source that is not one environment keystore', () => {
  const cases: [string[], RegExp][] = [
    [['--keystore', 'L1_RPC_URL'], /L1_RPC_URL is not an environment keystore/],
    [['--keystore', 'NAME_OWNER_KEYSTORE_JSON'], /NAME_OWNER_KEYSTORE_JSON is not an environment keystore/],
    [['--keystore', 'NOT_AN_INPUT'], /Unknown deployment input: NOT_AN_INPUT/],
    [['--keystore', 'NAME_OWNER_KEYSTORE', '--key-secret', 'some/secret'], /use either --key-secret or --keystore/],
    [['--keystore', 'NAME_OWNER_KEYSTORE', '--keystore', 'PORTAL_OWNER_KEYSTORE'], /unknown or repeated option/],
  ];
  for (const [flags, error] of cases) {
    assert.throws(() => parseArguments([config, directory, ...flags], 'test'), error, flags.join(' '));
  }
});
