---
title: Shared E2E infrastructure
---

# Shared E2E infrastructure

CI runs one sandbox and all compatible browser/SDK relayer suites in one `gantry-aztec-8cpu-ondemand` job. Suites are separate local processes; all services use localhost. Migration retains its own runner, provisioning, manifests, relayers and teardown.

## Run modes

```sh
# Two ordinary suites concurrently, plus isolated migration in CI.
gh workflow run ci-sandbox.yml --ref <branch> -f e2e_mode=canary

# Complete ordinary matrix at concurrency four, then ordered expiry scenarios (default).
gh workflow run ci-sandbox.yml --ref <branch>

# Local verification: requires installed/built dependencies, current artifacts and free sandbox ports.
pnpm --dir packages/backend exec tsx ../../scripts/e2e/run.mts canary
pnpm --dir packages/backend exec tsx ../../scripts/e2e/run.mts shared
```

`ci.yml` always selects the complete shared group. Manual runs also default to `shared`; `canary` is available for explicit verification. These modes affect only the full-stack E2E matrix; other SDK and backend jobs retain their existing stacks. No new credentials or network rules are required.

## Scheduling and isolation

[`scripts/e2e/suites.json`](../scripts/e2e/suites.json) assigns every Playwright spec and both SDK relayer suites one stable ID, runner and phase. Validation rejects missing or duplicate files, incorrect migration/preflight placement and warp scenarios in the ordinary pool. Preflight runs once before browser suites; the sandbox-free handoff bridge retains its own config and existing gate. Expiry order is explicit. Each whole expiry spec is exclusive because its setup, grace checks and expiry assertions all depend on the chain clock.

The runner starts the stack with `--no-ticker`, waits for services and the relayer, starts the fixture coordinator on loopback port 5099, and builds/serves the web app once on 5499. Ordinary suites use four processes (two in the canary), one Playwright worker per process, no retries, and continue after another suite fails. Once all ordinary processes finish, expiry specs run sequentially in manifest order. Each scenario retains its actual transaction, message and balance assertions.

Handles are derived from run, attempt, suite and case. Each browser context has fresh WebAuthn credentials and isolated browser storage. Each SDK suite gets fresh Schnorr credentials and a separate PXE directory; its contract ledger is already process-local. Each suite receives a fresh funded L1 sender and withdrawal recipient. The relayer uses prefunded Anvil account 8, the sequencer account 9, and the deployment/mint owner account 0. `SANDBOX_RELAYER_PRIVATE_KEY` changes only the sandbox relayer process, preserving the deployment owner.

The SDK test fixture service owns contract interactions through public Aztec and Oxide APIs. It serializes owner-only minting, then uses each suite's sender for transfers, approvals and portal deposits. Requests have idempotency IDs: repeated requests return the same confirmed result, conflicting reuse fails, and an uncertain failed transaction is not resubmitted. SDK fee-juice bridging uses the suite sender. No implementation is copied from upstream packages.

The coordinator serializes debug mining and time advancement. Progress requests name an observed block height and a target increment; overlapping requests are satisfied by the same observed progress, including real transactions. Explicit mining is paced at most once per two seconds. Warp requests require the sole active suite to be in the expiry phase. SDK fixtures use this same progress path instead of changing the node's global mining configuration.

Chain time is initialized once before consumers. The host and consumer setup check backend health and clock drift; the run fails before drift reaches the one-day freshness boundary. Expiry fixtures are created against the current chain time; the shared chain is never reset backward. Fresh-device cases run in the ordinary phase before expiry warps. With shared configuration absent, existing local test setup and funding paths remain available.

## Lifecycle and reports

The shared job has a 60-minute Actions timeout. The local runner has a 45-minute internal deadline covering startup, build and tests; provisioning, service readiness and each suite also have bounded waits. It refuses to start over an existing stack. Signals and failures stop owned process groups, stop the sandbox, and remove SDK PXE state. The workflow also runs best-effort teardown with `always()`. The sandbox teardown is idempotent; runner loss still depends on Gantry's ephemeral instance reclamation, which requires operator verification.

Each suite has its own log, result, browser trace/video/HTML report or Vitest JSON report. The job summary lists each result and duration. `summary.json` includes total elapsed time from stack startup through cleanup, the last successful host health check and the coordinator's exit status. `coordinator.jsonl` attributes requests, sender addresses, funding transaction receipts and mining progress to suites without recording private keys. State directories and signer keys are excluded from uploaded artifacts. Any suite failure, health failure or teardown failure fails the shared E2E job and therefore the aggregate CI gate.

Test stdout and stderr stream live with a `[suite-id]` prefix, including the test names and assertion failures. A failed suite also emits a GitHub error annotation attached to its spec file. Full logs and browser traces remain in the per-suite report directories.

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

## Follow-up: native parallel steps

GitHub introduced [native parallel and background steps](https://github.blog/changelog/2026-06-25-actions-steps-can-now-be-run-in-parallel/) in June 2026. After the timing comparison, evaluate exposing each suite as a named parallel step in the same Gantry job, retaining the shared stack, concurrency-four limit and exclusive expiry phase. This could provide separate native step logs and statuses without cross-runner networking. Verify compatibility with the Gantry runner version and failure/cancellation semantics before adopting it; the current implementation continues to run parallel local processes.
