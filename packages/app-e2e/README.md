# @obsidion/app-e2e

The app e2e suites that moved from Oxide (aztec-labs-eng/oxide#1678). Each suite starts its own anvil and Aztec node with upstream's e2e setup, and runs the periphery contracts, the relayer and the resolver gateway against Oxide's bridges. A suite on the light node (`*.light.test.ts`) starts zk.money's in-process light node and L1 sim instead (`src/test_utils/rollup/light_rollup_setup.ts`), with no anvil. The suites build on Oxide's bridge e2e harness (`@oxide/end-to-end` in `vendor/oxide`). `src/test_utils/README.md` describes the half of the harness that lives here.

The code keeps Oxide's file names, layout and formatting (`src/.prettierrc.json`). It runs under vitest instead of jest.

## Run

The suites need the Aztec toolchain's `anvil` on `PATH`, the compiled contracts (`pnpm bootstrap`), the generated `@oxide/noir-contracts.js` (`packages/tooling/sandbox-env/scripts/e2e-world/prepare.sh`) and Oxide's e2e harness:

```sh
pnpm --filter @obsidion/oxide-build build:e2e-harness
cd packages/app-e2e
scripts/run_test.sh src/e2e_relayer_floor.test.ts         # one suite, on the toolchain's anvil
pnpm test:e2e                                             # every suite on anvil, one at a time
scripts/run_test.sh src/e2e_record_update.light.test.ts   # one suite on the light node, with no anvil
pnpm test:e2e:light                                       # every suite on the light node
```

The inter-rollup migration suite (`src/inter_rollup.migration.ts`) runs every source of `packages/migration-lib/migration/sources.json`: the current code, staged from this checkout, and Oxide's pinned v1 release, whose artifact sits in a private release. `packages/migration-lib/migration/test.sh` describes how to fetch it.

The relay suites (`src/e2e_relay_*.test.ts`) run zk.money's L1 operations through aztec-relay instead of the Broadcaster and the Oxide relayer: the SDK requests a relay through the `RelaySponsor`, and aztec-relay's relayer, from `vendor/aztec-relay`, runs the call through the `RelayExecutor` and claims from the `RelayVault`. They need the vendored relayer built, after the steps above:

```sh
packages/tooling/sandbox-env/scripts/e2e-world/prepare-aztec-relay.sh
scripts/run_test.sh src/e2e_relay_sponsored.test.ts      # a deposit sweep and a two-transaction exit, automined
scripts/run_test.sh src/e2e_relay_latency_tip.test.ts    # an exit that pays for its own partial proof, with a prover node
```

CI runs each suite under `ci-full` (`scripts/test-cmds.sh --kind app`): a suite on anvil in a container of its own, a suite on the light node in its own process.
