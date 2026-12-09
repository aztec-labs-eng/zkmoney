import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const scope = 'plyg-alice';
const owner = `0x${'1'.repeat(40)}`;
const inputs = { claimFpcPasswordHash: `0x${'0'.repeat(63)}1`, nameOwner: owner, domainOwner: owner };

test('the real dry-plan CLI requires exact scoped public inputs before resolving a target', () => {
  const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));
  for (const [config, diagnostic] of [
    [{}, /public plan inputs for plyg-alice/],
    [{ 'plyg-other': inputs }, /public plan inputs for plyg-alice/],
    [{ [scope]: { ...inputs, rawPassword: 'not-allowed' } }, /only the public ClaimFPC password commitment/],
    [{ [scope]: { ...inputs, claimFpcPasswordHash: `0x${'f'.repeat(64)}` } }, /nonzero field/],
    [{ [scope]: { ...inputs, nameOwner: `0x${'0'.repeat(40)}` } }, /nameOwner must be nonzero/],
    [{ [scope]: { ...inputs, domainOwner: '' } }, /invalid domainOwner/],
    [{ [scope]: inputs }, /PERIPHERY_RESOLVED_TARGET is required for plyg-alice/],
  ] as const) {
    const run = spawnSync(
      process.execPath, ['--import', 'tsx', '--conditions=source', cli, 'prepare_playground_root', 'unused', 'unused'],
      {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          TARGET_ENVIRONMENT: scope,
          PLAYGROUND_PLAN_INPUTS: JSON.stringify(config),
          CLAIM_FPC_PASSWORD: 'fixture-is-not-a-commitment',
        },
      },
    );
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, diagnostic);
  }
});
