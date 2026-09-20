## Scripts

Just a collection of useful scripts for testing, debugging, and development.

Sandbox-free scripts included by `vitest.unit.config.ts` run with `pnpm test -- scripts/<file-name>.test.ts`. Live-node and generated-artifact scripts run with `pnpm test:sandbox -- scripts/<file-name>.test.ts` after their prerequisites are available.

Some live scripts require a local PXE. They use `.test.ts` because Vitest supplies the Aztec-compatible module transform.
