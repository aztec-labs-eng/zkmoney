// The entry of the source runner: the process that runs this release's own code for the inter-rollup migration tests
// of a later release. It speaks the protocol of `@obsidion/migration-lib` on stdin and file descriptor 3, and logs to
// stderr.
//
// The runner reuses the e2e test utilities outside vitest, so it first maps `vitest` to a shim and gives upstream
// `setup()` the global `expect` that it reads.
import { registerHooks } from 'node:module';

// The runner runs from source with tsx, so the hook names the shim's source.
const JEST_GLOBALS_SHIM = new URL('./jest_globals_shim.ts', import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'vitest') {
      return { url: JEST_GLOBALS_SHIM, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

// The same L1 fee setting that the e2e vitest setup file applies (see test_utils/l1_fee_env.ts).
process.env.L1_PRIORITY_FEE_BUMP_PERCENTAGE = '0';

const { expect } = await import('expect');
(globalThis as { expect?: unknown }).expect = expect;

const { serveRunner } = await import('@obsidion/migration-lib/runner_server.js');
const { SourceRunner } = await import('./source_runner.js');

try {
  await serveRunner(new SourceRunner().handlers());
  process.exit(0);
} catch (err) {
  console.error('migration-runner: stopping on error', err);
  process.exit(1);
}
