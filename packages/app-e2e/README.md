# @obsidion/app-e2e

The app e2e suites that moved from Oxide (aztec-labs-eng/oxide#1678). They run the periphery contracts, aztec-relay's relayer and the resolver gateway against Oxide's bridges, and each suite starts a chain of its own. A suite on the light node (`*.light.test.ts`) starts zk.money's in-process light node and L1 sim (`src/test_utils/rollup/light_rollup_setup.ts`). A suite that needs no rollup (`*.test.ts`) starts the L1 sim alone (`src/test_utils/l1/chain.ts`). The inter-rollup migration suite (`src/inter_rollup.migration.ts`) starts its own anvil and Aztec node with upstream's e2e setup (`src/test_utils/rollup/rollup_setup.ts`). The suites build on Oxide's bridge e2e harness (`@oxide/end-to-end` in `vendor/oxide`). `src/test_utils/README.md` describes the half of the harness that lives here.

An L1 call that a user asks for runs as production runs it: an L2 account asks for it on aztec-relay's `RelayLedger`, and aztec-relay's relayer runs it through the `RelayExecutor` (`src/test_utils/relay/relay_harness.ts`).

The code keeps Oxide's file names, layout and formatting (`src/.prettierrc.json`). It runs under vitest instead of jest.

## Run

The suites need the compiled contracts (`pnpm bootstrap`), the generated `@oxide/noir-contracts.js` (`packages/tooling/sandbox-env/scripts/e2e-world/prepare.sh`), Oxide's e2e harness and aztec-relay's relayer. The migration suite also needs the Aztec toolchain's `anvil` and `forge`, which `scripts/run_test.sh` puts on `PATH`:

```sh
pnpm --filter @obsidion/oxide-build build:e2e-harness
pnpm --filter @obsidion/aztec-relay-build build:relayer
cd packages/app-e2e
scripts/run_test.sh src/sipa_recovery.test.ts             # one suite on the L1 sim
pnpm test:e2e                                             # every suite on the L1 sim, one at a time
scripts/run_test.sh src/e2e_record_update.light.test.ts   # one suite on the light node
pnpm test:e2e:light                                       # every suite on the light node
```

The migration suite runs every source of `packages/migration-lib/migration/sources.json`: the current code, staged from this checkout, and Oxide's pinned v1 release, whose artifact sits in a private release. `packages/migration-lib/migration/test.sh` describes how to fetch it.

CI runs each suite under `ci-full` (`scripts/test-cmds.sh --kind app`): the migration suite and each suite on the L1 sim in a container of its own, each suite on the light node in its own process.
