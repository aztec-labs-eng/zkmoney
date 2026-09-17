---
title: Shared E2E infrastructure
---

# Shared E2E infrastructure

CI runs one sandbox and all compatible browser/SDK relayer suites in one `gantry-aztec-8cpu-ondemand` job. Each phase is its own workflow step: the fixture coordinator and the web preview are native background steps, four native `parallel:` lane steps run the ordinary suites, and the expiry suites follow in one sequential step. Suites are separate local processes; all services use localhost. Migration retains its own runner, provisioning, manifests, relayers and teardown.

## Run modes

```sh
# Two ordinary suites concurrently, plus isolated migration in CI.
gh workflow run ci-sandbox.yml --ref <branch> -f e2e_mode=canary

# Complete ordinary matrix at concurrency four, then ordered expiry scenarios (default).
gh workflow run ci-sandbox.yml --ref <branch>

# Local verification: requires installed/built dependencies, current artifacts and free sandbox ports.
# Same steps as CI, chained in one process; lanes are child processes.
pnpm --dir packages/backend exec tsx ../../scripts/e2e/run.mts local canary
pnpm --dir packages/backend exec tsx ../../scripts/e2e/run.mts local shared

# Step by step, as the workflow runs it (the identity `prepare` prints is read by every later step).
eval "$(pnpm --dir packages/backend exec tsx ../../scripts/e2e/run.mts prepare canary)"
pnpm --dir packages/backend exec tsx ../../scripts/e2e/run.mts up      # then build, preview &, ready, preflight, lane 1..4, expiry, report
```

`ci.yml` always selects the complete shared group. Manual runs also default to `shared`; `canary` is available for explicit verification. These modes affect only the full-stack E2E matrix; other SDK and backend jobs retain their existing stacks. No new credentials or network rules are required.

## Scheduling and isolation

[`scripts/e2e/suites.json`](../scripts/e2e/suites.json) assigns every Playwright spec and both SDK relayer suites one stable ID, runner and phase. Validation rejects missing or duplicate files, incorrect migration/preflight placement and warp scenarios in the ordinary pool. Preflight runs once before browser suites; the sandbox-free handoff bridge retains its own config and existing gate. Expiry order is explicit. Each whole expiry spec is exclusive because its setup, grace checks and expiry assertions all depend on the chain clock.

`run.mts` is one subcommand per step. `prepare` validates the manifest, refuses to start over an existing stack, and writes the run identity (run key, run directory, mode, coordinator URL, a 45-minute absolute deadline and the masked control key) to the job environment. `up` starts the stack with `--no-ticker` and waits for the relayer; `build` builds the web app once; the coordinator (loopback port 5099) and `preview` (port 5499) run as background steps; `ready` and `preflight` gate the lanes. Each of the four lane steps calls `run.mts lane N`, which claims ordinary suites from the coordinator's control-key-gated `claim` operation until none remain, so short suites back-fill behind long ones without a lane assignment in the manifest (the canary exposes only its two suites, so two lanes exit at once). A retried claim reuses its request ID, so a lost response cannot consume a second suite. `expiry` then runs the expiry specs sequentially in manifest order. Each scenario retains its actual transaction, message and balance assertions.

Handles are derived from run, attempt, suite and case. Each browser context has fresh WebAuthn credentials and isolated browser storage. Each SDK suite gets fresh Schnorr credentials and a separate PXE directory; its contract ledger is already process-local. Each suite receives a fresh funded L1 sender and withdrawal recipient. The relayer uses prefunded Anvil account 8, the sequencer account 9, and the deployment/mint owner account 0. `SANDBOX_RELAYER_PRIVATE_KEY` changes only the sandbox relayer process, preserving the deployment owner.

The SDK test fixture service owns contract interactions through public Aztec and Oxide APIs. It serializes owner-only minting, then uses each suite's sender for transfers, approvals and portal deposits. Requests have idempotency IDs: repeated requests return the same confirmed result, conflicting reuse fails, and an uncertain failed transaction is not resubmitted. SDK fee-juice bridging uses the suite sender. No implementation is copied from upstream packages.

The coordinator serializes debug mining and time advancement. Progress requests name an observed block height and a target increment; overlapping requests are satisfied by the same observed progress, including real transactions. Explicit mining is paced at most once per two seconds. Warp requests require the sole active suite to be in the expiry phase. SDK fixtures use this same progress path instead of changing the node's global mining configuration.

Chain time is initialized once before consumers. The host and consumer setup check backend health and clock drift; the run fails before drift reaches the one-day freshness boundary. Expiry fixtures are created against the current chain time; the shared chain is never reset backward. Fresh-device cases run in the ordinary phase before expiry warps. With shared configuration absent, existing local test setup and funding paths remain available.

## Lifecycle and reports

The shared job has a 60-minute Actions timeout and every step its own `timeout-minutes`; the 45-minute deadline from `prepare` aborts any step's own consumer first. Long-running steps `exec` [`scripts/e2e/forward-signals.sh`](../scripts/e2e/forward-signals.sh), which runs the command as its own process group and forwards TERM and INT to the group: the runner signals only a step's entry process, and without it the node grandchild under pnpm and tsx survives both `cancel` and job cancellation. A lane polls coordinator health every 15 seconds while its suite runs and aborts that suite when the stack is unhealthy; on a signal it stops its own process group. A failed lane is the red step: a failure inside `parallel:` is reported at the group's implicit wait-all, so the other lanes run to completion first. The expiry step and the final health check run after a failed lane but not after a cancel or a stack that never passed preflight. The coordinator and preview never exit on their own, so explicit `cancel` steps stop them before `sandbox:down`; both cancel steps also run on the migration entry, where the background steps were skipped. The sandbox teardown is idempotent; runner loss still depends on Gantry's ephemeral instance reclamation, which requires operator verification.

Each suite has its own log, `result.json` (with the lane that ran it), browser trace/video/HTML report or Vitest JSON report. `report` runs after `sandbox:down` under `always()` and receives that step's outcome: it rebuilds the run from the manifest, the per-suite results and the per-step records, writes `summary.json` (elapsed time from `prepare` through cleanup, the coordinator's last persisted health from `health.json`) and the job summary table, and fails the job if any expected suite is failed or has no result, any lane, expiry or health record is failed or absent, or the teardown did not succeed. The verdict is [`scripts/e2e/report.mts`](../scripts/e2e/report.mts), covered by `report.test.mts`. `coordinator.jsonl` attributes claims, requests, sender addresses, funding transaction receipts and mining progress to lanes and suites without recording private keys. State directories and signer keys are excluded from uploaded artifacts.

Each lane step has its own native log; inside it, every suite's output sits in a collapsible group named by suite ID. A failed suite also emits a GitHub error annotation attached to its spec file, which is what points at the spec when a lane ran several suites. Full logs and browser traces remain in the per-suite report directories.

A rerun starts a new stack and namespace. There are no remote descriptors, SSH keys, cross-job readiness or completion messages.

## Verification and performance follow-ups

Continue verification toward three complete successful shared-mode runs with zero test retries. Verify the SDK relayer suites, accumulated clock drift, all sequential expiry scenarios, browser/backend date assumptions and migration isolation. Exercise failed consumers, host failure, cancellation, interrupted provisioning and repeated cleanup; require local resources to be reclaimed within the shutdown budget and have the Gantry operator confirm instance destruction after runner loss.

Measure all E2E job runner time, including provisioning, builds, migration and teardown, against the selected `next` baseline below. The performance targets are at least 20% lower aggregate runner consumption and no more than 10% longer elapsed E2E gate duration. The first measured shared run met both targets against that baseline; repeat-run verification remains pending.

### Comparison with `next`

The baseline is the recent merge to `next` at `f854309e3`, the base of this change. Both linked runs completed their E2E jobs successfully.

| Run | E2E runner time | E2E elapsed time |
| --- | --- | --- |
| [Merged `next`, `f854309e3`](https://github.com/aztec-labs-eng/obsidion-wallet/actions/runs/35123514399) | 88m 33s | 24m 36s |
| [This PR](https://github.com/aztec-labs-eng/obsidion-wallet/actions/runs/35172049379) | 33m 51s | 23m 42s |

Runner time sums all E2E job durations (nine in the `next` baseline, two in this PR), including migration, setup, report upload and teardown. Elapsed time runs from the first E2E job starting to the last E2E job completing; it includes delays between job starts, which were larger in the baseline. Contract artifact compilation and unrelated sandbox jobs are outside both measurements.

This PR used **61.8% less E2E runner time** and finished **3.7% sooner** than the `next` baseline. Within the shared job, ordinary suites took 6m 19s and sequential expiry suites took 6m 52s. These are results from one measured run.

## What is native and what is ours

GitHub's parallel steps (June 2026; the Gantry runners run actions/runner 2.336.0) replaced the in-process four-worker pool, the health timer that aborted every suite at once, the in-process teardown of every consumer and service, the in-memory results array, and the `[suite-id]` live-log prefixing that `run.mts` carried when one process supervised all suites; the child list and abort controller remain, scoped to one step's process. Each lane and the expiry step record their own outcome under `steps/`, and `report` requires every one of them, every suite result and a successful teardown; a final health check of the coordinator and the preview runs after the last suite and records its own outcome, so a service that died late cannot pass the gate. They cannot replace chain coordination: funding-key ownership, paced and deduplicated mining, exclusive warps, readiness gating and idempotent fixtures stay in the coordinator, and every test helper is unchanged. The lane count is fixed at four literal steps because `parallel:` has no concurrency cap and allows at most ten concurrent background steps.
