---
title: Shared E2E infrastructure
---

# Shared E2E infrastructure

CI runs compatible browser and SDK relayer suites against one sandbox on one `gantry-aztec-8cpu-ondemand` runner. Migration remains a separate matrix entry because it replaces deployments. An earlier single-command shared-stack run used 61.8% less E2E runner time than the previous per-shard layout; the exact refactored worktree described here has not run in GitHub yet.

## Execution model

After the checkout has its dependencies, compiled contract artifacts, package `dist/` outputs and Playwright Chromium, one provider-neutral command owns the shared runtime:

```sh
pnpm e2e:shared shared --lanes 4
```

The command does not install the pinned Aztec/Foundry toolchain or build its static inputs. From an otherwise prepared checkout with the Oxide submodule initialized, generate those inputs first:

```sh
pnpm i
pnpm build-contracts
pnpm --filter @obsidion/config-client build
(cd packages/front-core && pnpm build:sdk && pnpm build)
pnpm --dir packages/web-wallet exec playwright install chromium
```

CI obtains the contract artifacts from the `build-contracts` job and builds or restores the same package chain before invoking `e2e:shared`.

It has these phases:

1. Start one sandbox and build the web wallet once.
2. Start the fixture coordinator and web preview as managed child processes.
3. Run preflight once.
4. Run a configurable in-process lane pool. Each lane takes the next ordinary suite from the local queue, preserving load balancing without making the concurrency model depend on a CI provider.
5. Run clock-warping expiry suites sequentially after the lanes join.
6. Check stack health, stop child processes, clean up the sandbox and write provider-neutral JSON and Markdown summaries.

Suite failures are recorded without abandoning the queue, so the other lanes and the ordered expiry phase still finish. Infrastructure failure aborts the process group. Cleanup and reporting live in the command's `finally` path; GitHub retains one outer `always()` cleanup as a cancellation safety net.

`ci.yml` selects the complete `shared` run. Manual `ci-sandbox.yml` dispatches may select `canary`, which runs the manifest entries marked `canary` and skips expiry suites.

GitHub is only an adapter: it provisions dependencies, invokes the command, appends `summary.md` to the job summary and uploads the report directory. The runner does not read `GITHUB_*` variables or use workflow commands. `E2E_LANES` or `--lanes` can select 4, 5, 8 or another value from 1–32 without changing workflow structure.

The runner is split by responsibility under `scripts/e2e/run/`: `config.ts` owns inputs and timeouts, `processes.ts` owns child-process lifecycle, `control-client.ts` owns the trusted coordinator control protocol, `environment.ts` owns stack and preview stages, `suites.ts` owns suite selection and the lane pool, `report.ts` owns durable results, and `orchestration.ts` states their execution order. The top-level `run.mts` only loads configuration and calls the orchestrator.

Everything the suites themselves load sits directly under `scripts/e2e/`, and the dependency runs one way: packages import from here, nothing here imports from a package. `suite-client.ts` is the unprivileged fixture client the test processes use, `build-env.ts` holds the Vite inputs the build is baked with, and `manifest.ts` is the single typed view of `suites.json` that the runner and the coordinator share.

## Manifest and isolation

[`scripts/e2e/suites.json`](../scripts/e2e/suites.json) is the single suite inventory. [`scripts/e2e/suites.mjs`](../scripts/e2e/suites.mjs) rejects missing or duplicate specs, incorrect isolated/preflight placement, and clock-mutating specs outside the expiry phase. It stays plain `.mjs` because the GitHub matrix step loads it with bare node.

Every suite gets a stable ID, unique handles, a fresh funded L1 sender and withdrawal recipient, and a separate report/PXE directory. The coordinator serializes owner-only funding, debug mining and time advancement. Expiry suites require exclusive access. No Aztec or Oxide implementation logic is copied into the harness.

The shared stack uses `--no-ticker`; suites request only the block progress they need. The coordinator initializes chain time once and rejects unsafe clock drift. Migration owns a different stack and teardown lifecycle.

## Results

Each suite writes one `result.json` plus its Playwright or Vitest artifacts. The runner writes `summary.json` and `summary.md` with suite, phase, lane, result and duration; GitHub merely publishes the Markdown file. Missing results, failed setup/preflight/health/cleanup, or failed suites make the command fail. Signer keys and PXE state are removed before upload.

The coordinator's mining, warp, exclusivity and idempotency rules, the manifest and the matrix it emits are covered by unit tests on a plain runner — the `shared-e2e-harness` lane in `ci-unit.yml`:

```sh
node --test scripts/e2e/suites.test.mjs
cd packages/backend && pnpm exec tsx --test ../../scripts/e2e/coordinator.test.ts
```

The orchestration is typechecked against the sdk's own config, which needs that job's built dependency chain:

```sh
pnpm --dir packages/sdk typecheck:shared-e2e
```
