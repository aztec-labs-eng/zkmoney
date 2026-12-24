import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { publishRootL2 } from '../deployment/prepare_root_bindings.js';
import { feesInputs } from '../fees/fees.js';
import {
  type RelayLedgerNode,
  parseRelaySeed,
  pinnedRelayLedgerClassId,
  readRelaySeed,
  requireRelayLedger,
} from '../fees/relay_seed.js';
import { root } from '../lib/commands.js';
import { feesSeed, hex, l2, memoryStore, relaySeed as seed } from './fixtures.js';

type Json = Record<string, unknown>;

test('a relay seed names three pinned contracts and the ledger, in lowercase', () => {
  assert.deepEqual(parseRelaySeed(seed), seed);
  const mixedCase = (value: string) => `0x${value.slice(2).toUpperCase()}`;
  assert.deepEqual(
    parseRelaySeed({
      ...seed,
      vault: { address: mixedCase(seed.vault.address), codeHash: mixedCase(seed.vault.codeHash) },
      ledger: mixedCase(seed.ledger),
    }),
    seed,
  );
  for (const [changed, message] of [
    [{ vault: { ...seed.vault, address: hex('0', 40) } }, /relay vault address must be nonzero/],
    [{ executor: { address: seed.executor.address } }, /relay executor must contain exactly address, codeHash/],
    [{ oxideWithdrawer: { ...seed.oxideWithdrawer, codeHash: '0x1' } }, /relay oxideWithdrawer codeHash/],
    [{ executor: seed.vault }, /must be three contracts/],
    [{ ledger: hex('0', 64) }, /relay ledger must be nonzero/],
    [{ ledger: seed.vault.address }, /relay ledger/],
    [{ timestamper: seed.vault }, /exactly vault, executor, oxideWithdrawer, ledger/],
    [{ ledger: undefined }, /exactly vault, executor, oxideWithdrawer, ledger/],
  ] as [Json, RegExp][]) {
    assert.throws(() => parseRelaySeed(JSON.parse(JSON.stringify({ ...seed, ...changed }))), message);
  }
});

test('fees stop without every term of both funders or a relay seed, and the error names what the seed lacks', async () => {
  const environments = mkdtempSync(path.join(os.tmpdir(), 'zkmoney-relay-seed-'));
  const seeds = path.join(environments, 'deployments/seeds/v6-prod');
  const file = (kind: string) => path.join(seeds, kind, 'fee-test.json');
  const write = (kind: string, value: unknown) => {
    mkdirSync(path.join(seeds, kind), { recursive: true });
    writeFileSync(file(kind), JSON.stringify(value));
  };
  const common = {
    chainId: 1,
    registryAddress: hex('1', 40),
    registryCodeHash: hex('1', 64),
    rollupVersion: l2.rollupVersion,
    rollup: l2.rollup,
    portalOwner: hex('4', 40),
  };
  const derive = () => Promise.reject(new Error('the run derives no ClaimFPC for these seeds'));
  const inputs = () => feesInputs('v6-prod', 'fee-test', common, memoryStore(), derive, undefined);
  const stopsAt = (message: string) => (error: unknown) => (error as Error).message === message;
  const previous = process.env.ZKMONEY_ENVIRONMENTS_DIR;
  process.env.ZKMONEY_ENVIRONMENTS_DIR = environments;
  try {
    const { relayPool: _relayPool, ...unfunded } = feesSeed;
    const { amountPerPeriod, period } = feesSeed.pool;
    write('fees', { ...unfunded, pool: { amountPerPeriod, period } });
    await assert.rejects(
      inputs,
      stopsAt(
        'fees fee-test need pool.minFundableBalance, pool.idleTimeout, pool.activeUntil, pool.reserve, relayPool ' +
          `in their seed: ${file('fees')}`,
      ),
    );
    write('fees', { ...feesSeed, relayPool: { amountPerPeriod, period } });
    await assert.rejects(
      inputs,
      stopsAt(
        'fees fee-test need relayPool.minFundableBalance, relayPool.idleTimeout, relayPool.activeUntil, ' +
          `relayPool.reserve in their seed: ${file('fees')}`,
      ),
    );
    write('fees', feesSeed);
    await assert.rejects(inputs, stopsAt(`missing checked-in relay seed: ${file('relays')}`));
    write('relays', seed);
    assert.deepEqual(readRelaySeed('v6-prod', 'fee-test').seed, seed);
  } finally {
    if (previous === undefined) delete process.env.ZKMONEY_ENVIRONMENTS_DIR;
    else process.env.ZKMONEY_ENVIRONMENTS_DIR = previous;
    rmSync(environments, { recursive: true, force: true });
  }
});

test('a run that lacks its relay seed stops before it publishes the Broadcaster', async () => {
  const environments = mkdtempSync(path.join(os.tmpdir(), 'zkmoney-relay-seed-'));
  // The command writes only to a gitignored directory of the repository.
  mkdirSync(path.join(root, 'dist'), { recursive: true });
  const out = mkdtempSync(path.join(root, 'dist/publish-root-l2-'));
  const seeds = path.join(environments, 'deployments/seeds/v6-prod');
  mkdirSync(path.join(seeds, 'fees'), { recursive: true });
  writeFileSync(path.join(seeds, 'fees/fee-test.json'), JSON.stringify(feesSeed));
  const selection = path.join(environments, 'selection.json');
  writeFileSync(
    selection,
    JSON.stringify({
      environment: 'v6-prod',
      oxideDeployment: 'dep-test',
      bridges: { dai: 'brg-dai-test' },
      channel: 'chn-test',
      accounts: 'acc-test',
      forwardingTables: { main: 'ftb-test' },
      nameCore: { id: 'nc-test', forwardingTable: 'main' },
      features: {},
      fees: 'fee-test',
    }),
  );
  const previous = process.env.ZKMONEY_ENVIRONMENTS_DIR;
  process.env.ZKMONEY_ENVIRONMENTS_DIR = environments;
  try {
    await assert.rejects(publishRootL2([selection, out]), {
      message: `missing checked-in relay seed: ${path.join(seeds, 'relays/fee-test.json')}`,
    });
  } finally {
    if (previous === undefined) delete process.env.ZKMONEY_ENVIRONMENTS_DIR;
    else process.env.ZKMONEY_ENVIRONMENTS_DIR = previous;
    rmSync(environments, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test('the relay ledger must be live on the L2, with the pinned class and the vault of the seed', async () => {
  const classId = pinnedRelayLedgerClassId();
  assert.match(classId, /^0x[0-9a-f]{64}$/);
  const instance = {
    currentContractClassId: classId,
    immutablesHash: `0x${seed.vault.address.slice(2).padStart(64, '0')}`,
  };
  const node = (found: typeof instance | undefined): RelayLedgerNode => ({
    getContract: async at => (at.toString() === seed.ledger ? found : undefined),
  });
  await requireRelayLedger(node(instance), seed, classId);
  await assert.rejects(requireRelayLedger(node(undefined), seed, classId), /is not visible at the checkpointed tip/);
  await assert.rejects(
    requireRelayLedger(node({ ...instance, currentContractClassId: hex('d', 64) }), seed, classId),
    /has the class 0xd{64}, not the pinned/,
  );
  await assert.rejects(
    requireRelayLedger(node({ ...instance, immutablesHash: hex('0', 63) + '1' }), seed, classId),
    /belongs to another vault/,
  );
});
