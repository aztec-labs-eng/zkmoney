---
title: Shared E2E infrastructure
---

# Shared E2E infrastructure

CI runs compatible browser and SDK relayer suites in two groups on `gantry-aztec-8cpu-ondemand` runners: ordinary suites share one sandbox while clock-warping expiry suites share another. The groups run concurrently so the ordered expiry tail does not extend the ordinary job's critical path. Migration remains a separate matrix entry because it replaces deployments.

## Execution model

After the checkout has its dependencies, compiled contract artifacts, package `dist/` outputs and Playwright Chromium, one provider-neutral command owns the shared runtime:

```sh
pnpm e2e:shared shared --lanes 4
```

`shared` remains the complete local run. CI invokes `ordinary` and `expiry` separately so each group owns an isolated stack; `canary` remains the short manual probe.

The command does not install the pinned Aztec/Foundry toolchain or build its static inputs. From an otherwise prepared checkout with the Oxide submodule initialized, generate those inputs first:

```sh
pnpm i
pnpm build-contracts
pnpm build:web-deps
pnpm --dir packages/web-wallet exec playwright install chromium
```

`pnpm build:web-deps` is the root closure command; it reaches `@obsidion/e2e-harness` through the sdk's declared development dependency, so the suite client the specs import is built with the rest of the chain.

The main CI workflow calls `ci-contracts.yml` once. Package tasks and sandbox jobs download its `contract-artifacts` from the current run. Repository invariants run independently. Standalone sandbox dispatch calls the same producer before its consumers. Each E2E job builds or restores its package chain before invoking `e2e:shared`.

Depending on the selected mode, it has these phases:

1. Start one sandbox and build the web wallet once.
2. Start the fixture coordinator and web preview as managed child processes.
3. Run preflight once.
4. Run a configurable in-process lane pool when the mode selects ordinary suites. Each lane takes the next suite from the local queue, preserving load balancing without making the concurrency model depend on a CI provider. The queue starts the longest suites first by the measured seconds in [`durations.json`](../packages/e2e-harness/durations.json); a suite missing from it starts before every measured one.
5. Run clock-warping expiry suites sequentially when the mode selects expiry suites.
6. Check stack health, stop child processes, clean up the sandbox and write provider-neutral JSON and Markdown summaries.

Suite failures are recorded without abandoning the queue, so the other lanes and the ordered expiry phase still finish. Infrastructure failure aborts the process group. Cleanup and reporting live in the command's `finally` path; GitHub retains one outer `always()` cleanup as a cancellation safety net.

`ci.yml` selects the complete suite, which `ci-matrix.mjs` maps to concurrent `ordinary` and `expiry` jobs plus the isolated migration job. Manual `ci-sandbox.yml` dispatches may select `canary`, which runs the manifest entries marked `canary` and skips expiry suites.

GitHub is only an adapter: it provisions dependencies, invokes the command, appends `summary.md` to the job summary and uploads the report directory. The runner does not read `GITHUB_*` variables or use workflow commands. `E2E_LANES` or `--lanes` can select 4, 5, 8 or another value from 1–32 without changing workflow structure; CI runs 4 on its 8-vCPU runner, where eight lanes saturate the CPU and suites time out. On a larger machine more lanes also shorten each suite, because the coordinator's progress requests are satisfied by any suite's block.

The runner is split by responsibility under `packages/e2e-harness/src/run/`: `config.ts` owns inputs and timeouts, `processes.ts` owns child-process lifecycle, `control-client.ts` owns the trusted coordinator control protocol, `environment.ts` owns stack and preview stages, `suites.ts` owns suite selection and the lane pool, `report.ts` owns durable results, and `orchestration.ts` states their execution order. The top-level `run.mts` only loads configuration and calls the orchestrator.

Everything the suites themselves load is exported by the `@obsidion/e2e-harness` workspace package, and the dependency runs one way: `@obsidion/sdk` and `@obsidion/web-wallet` declare it as a development dependency and import it by name, and the harness depends on no workspace package. `@obsidion/ci-sandbox-e2e` and `@obsidion/ci-sandbox-sdk` depend on it too, so a harness change selects the SDK sandbox and E2E suites through the ordinary package graph rather than a routing rule. `suite-client` is the unprivileged fixture client the test processes use, `build-env` holds the Vite inputs the build is baked with, and `manifest` is the single typed view of `suites.json` that the runner and the coordinator share. The coordinator server itself stays under `packages/sdk/test/shared-stack/`, because it drives L1 and Aztec clients the sdk already depends on.

## Manifest and isolation

[`packages/e2e-harness/suites.json`](../packages/e2e-harness/suites.json) is the single suite inventory. [`src/suites.mjs`](../packages/e2e-harness/src/suites.mjs) rejects missing or duplicate specs, incorrect isolated/preflight placement, and clock-mutating specs outside the expiry phase, and [`src/ci-matrix.mjs`](../packages/e2e-harness/src/ci-matrix.mjs) turns it into the job matrix. Both stay plain `.mjs` because the GitHub matrix step loads them with bare node before anything is installed.

Every suite gets a stable ID, unique handles, a fresh funded L1 sender and withdrawal recipient, and a separate report/PXE directory. The coordinator mints one token pool to its own treasury key at startup, serializes the treasury's sends, debug mining and time advancement, and lets each suite sign its own portal and SIPA transactions. Expiry suites require exclusive access. No Aztec or Oxide implementation logic is copied into the harness.

The shared stack uses `--no-ticker`; suites request only the block progress they need. The coordinator initializes chain time once and rejects unsafe clock drift. Migration owns a different stack and teardown lifecycle.

## Results

Shared jobs upload `summary.json`, `summary.md`, and each available suite `result.json` as `shared-e2e-results-<group>-<run>-<attempt>`. This small artifact supports timing analysis without downloading traces. The existing `shared-e2e-<group>-<run>-<attempt>` artifact retains diagnostics and report copies for compatibility. Both uploads run independently on failure. Upload errors warn without changing test outcomes.

Each suite writes one `result.json` plus its Playwright or Vitest artifacts. The runner writes `summary.json` and `summary.md` with suite, phase, lane, result and duration; GitHub merely publishes the Markdown file. Missing results, failed setup/preflight/health/cleanup, or failed suites make the command fail. Signer keys and PXE state are removed before upload.

The coordinator's mining, warp, exclusivity and idempotency rules, the manifest and the matrix it emits are covered by the package's canonical `test`, which the package runner collects whenever the harness or one of its dependents changes:

```sh
pnpm --filter @obsidion/e2e-harness test
pnpm --filter @obsidion/e2e-harness typecheck
```

The coordinator server is typechecked against the sdk's own config in the shared job, which has that job's built dependency chain:

```sh
pnpm --filter @obsidion/sdk typecheck:shared-e2e
```
