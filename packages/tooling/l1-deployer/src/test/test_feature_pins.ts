import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { keccak256 } from 'viem';

import { readFeaturePin, withPinFork } from '../feature/feature_pins.js';
import { run } from '../lib/commands.js';

const anvilMissing = () => Boolean(spawnSync('anvil', ['--version']).error);

test('a pin of a contract that the fork has not written is the hash of its code after the fork mines a block', async t => {
  if (anvilMissing()) {
    t.skip('needs Anvil');
    return;
  }
  const target = `0x${'a'.repeat(40)}`;
  const code = '0x60016000f3';
  const pin = await withPinFork(undefined, async source => {
    run('cast', ['rpc', 'anvil_setCode', target, code, '--rpc-url', source]);
    return withPinFork(source, async fork => {
      run('cast', ['rpc', 'anvil_mine', '1', '--rpc-url', fork]);
      return readFeaturePin(
        fork,
        { address: target, salt: `0x${'1'.repeat(64)}`, initcodeHash: `0x${'2'.repeat(64)}` },
        [],
      );
    });
  });
  assert.equal(pin.codeHash, keccak256(code));
});
