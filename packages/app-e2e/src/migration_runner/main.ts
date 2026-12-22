import { registerHooks } from 'node:module';

const JEST_GLOBALS_SHIM = new URL('./jest_globals_shim.ts', import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'vitest') {
      return { url: JEST_GLOBALS_SHIM, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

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
