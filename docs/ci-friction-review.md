---
title: Reduce CI friction in obsidion-wallet
---

# Reduce CI friction in obsidion-wallet

Start with unreliable feedback and repeated contract compilation. Keep the package graph and full affected-suite coverage. Measure queue delay separately from execution before adding runners or shards.

This review uses `next` at [`df8e856144`](https://github.com/aztec-labs-eng/obsidion-wallet/commit/df8e856144d1c7a949e2d487a46fcf991f9a041f), fetched on October 21, 2026. The draft stack implements timing collection, separate E2E result artifacts, and one contract producer. Other ranked changes remain proposals or belong to existing PRs.

## Expected gains

These estimates describe the implemented stack. They exclude the separate reliability fixes and proposed result caching.

| Scope | Expected gain | Limit |
| --- | --- | --- |
| [#2768: investigation and timing collector](https://github.com/aztec-labs-eng/obsidion-wallet/pull/2768) | Replace manual timing aggregation with one repeatable command. No direct CI runtime saving | Developer time saved depends on investigation frequency and is unmeasured |
| [#2769: separate E2E results](https://github.com/aztec-labs-eng/obsidion-wallet/pull/2769) | Avoid large diagnostic downloads for routine analysis. The inspected run's result-only ZIP is about 9 KB versus 1.03 GB | Over 99.99% fewer downloaded bytes for that example. Tests and diagnostic storage remain unchanged |
| [#2770: shared contract producer](https://github.com/aztec-labs-eng/obsidion-wallet/pull/2770) | Expect about six fewer runner-minutes when both existing paths otherwise compile missing contracts | Little direct wall-time gain because compilation currently runs in parallel. Warm-cache savings are smaller and unquantified |
| Whole stack | Combine the compiler savings with cheap, repeatable diagnosis. Expect little direct reduction in merge feedback time | No compiler saving on runs without duplicate compilation. Product failures and E2E suite durations remain unchanged |

The six-minute estimate rounds the removed package compiler's 355-second median. Net savings depend on setup and artifact transfer costs. The 9 KB ZIP comes from an offline recompression of the observed run's 27 result files, totaling 10,590 uncompressed bytes. It is a payload estimate, not a measured Actions upload. Package-only runs can become slower because the producer adds a job handoff. Validate the existing wall-time thresholds before merge.

## Compare the observed runs

The initial sample contains the latest 100 `CI` runs at approximately 14:19 UTC. It contains 39 skipped PR runs, 22 cancelled PR runs, and ten queued PR runs. These counts describe a busy interval, not long-term failure rates. Draft gating explains skipped runs. Cancellation already exists, so adding cancellation is not an optimization opportunity.

The deeper sample takes the first 20 successful or failed runs from that list. It includes repeated branches, dispatches, pushes, failures, and different package plans. It deliberately excludes cancelled whole runs. Do not compare its failure fraction with a repository reliability target. [The baseline](ci-friction/baseline.json) records run links and job aggregates.

| Job | Samples | Median execution | Maximum execution | Median queue |
| --- | --- | --- | --- | --- |
| Ordinary web E2E | 17 | 1,678 s | 1,834 s | 40 s |
| Expiry web E2E | 17 | 1,343 s | 1,615 s | 38 s |
| Migration web E2E | 17 | 1,033 s | 1,297 s | 43 s |
| Declared package tasks | 18 | 814 s | 1,114 s | See baseline |
| Contract producer | 18 | 444 s | 961 s | 33 s |
| SDK shard 4 | 16 | 688 s | 706 s | 66 s |
| Repository invariants | 20 | 84 s | 99 s | See baseline |

Execution measures `started_at` through `completed_at`, including setup and uploads. Queue measures job creation through start. Dependency waits occur outside that queue measurement. Failed steps and runner losses can distort maximum execution.

Successful contract compilation steps took a median 408 seconds in the sandbox producer and 355 seconds in package CI. Both workflows restore the same Noir store and compile concurrently. The medians are separate observations, not a paired estimate of savings.

Successful ordinary E2E steps took a median 1,428 seconds across eight runs. The dependency build took a median 104 seconds across 17 runs. Playwright system dependency installation took a median ten seconds. Replacing apt installation is therefore a lower priority than suite reliability and sandbox setup.

One successful workflow took 190 minutes from creation through its last update. Its job execution total was about 241 minutes. Workflow elapsed time includes dependency waits, queueing, and possible rerun history. It is not a test duration. [Inspect the run](https://github.com/aztec-labs-eng/obsidion-wallet/actions/runs/39584731642).

## Rank the changes

Ranks balance measured friction, implementation cost, correctness risk, and maintenance cost. Savings are hypotheses unless identified as observations.

| Rank | Change | Expected value | Cost and risk | Action |
| --- | --- | --- | --- | --- |
| 1 | Fix recurring E2E behavior failures | Avoid repeated full-CI investigations and reruns | Medium. Preserve assertions and fix the behavior | Review existing #2765 first |
| 2 | Compile contracts once within each main CI run | Remove one duplicate compiler and toolchain setup on affected runs | Medium. Producer failure and skip propagation need explicit gates | Implement in this stack |
| 3 | Make timing and result data cheap to obtain | Shorten diagnosis and support repeatable optimization decisions | Low. Additive artifacts and a read-only collector | Implement in this stack |
| 4 | Audit environment capability dependencies | Avoid unnecessary sandbox jobs for unrelated package changes | Medium. Missing edges can silently omit tests | Inventory before changing manifests |
| 5 | Refresh duration weights and examine the slowest suites | Reduce scheduling tails without increasing concurrency | Low for weights. Medium for suite refactors | Use several successful reports first |
| 6 | Add a smoke-first feedback tier | Report common failures earlier | Medium. Smoke-only merge gates reduce coverage | Keep full affected coverage until policy is decided |
| 7 | Evaluate exact-input E2E result reuse | Skip unchanged expensive environments | High invalidation burden | Review existing #1907 before adding another cache |
| 8 | Consolidate old setup paths and harden cache contracts | Reduce cache maintenance and intermittent setup failures | Low to medium. Avoid broad cache expansion | Follow observed misses, not speculation |

### Fix behavior before hiding failures

The [`v6` run 39609815996](https://github.com/aztec-labs-eng/obsidion-wallet/actions/runs/39609815996) passed setup, preflight, health, and cleanup. `savings-balances` was its only failed suite. That suite took 686 seconds. Twenty-four ordinary suites passed. The assertion detects a balance change after syncing ends.

[PR #2765](https://github.com/aztec-labs-eng/obsidion-wallet/pull/2765) already targets replay completion and cent rounding. Its description reports 17 failures in 31 ordinary runs. That count comes from the PR author's investigation, not this sample. Review and benchmark that fix rather than adding retries or weakening the assertion.

The [passkey dispatch](https://github.com/aztec-labs-eng/obsidion-wallet/actions/runs/39593046510) failed `onboarding-recovery`, with `Expected: true` and `Received: false`. Setup took 527 seconds, while the failing suite took 49 seconds. These are different failures. Treating every red ordinary job as infrastructure would conceal product regressions.

[PR #2556](https://github.com/aztec-labs-eng/obsidion-wallet/pull/2556) addresses lost FPC Spot runners and diagnostic preservation. [PR #2596](https://github.com/aztec-labs-eng/obsidion-wallet/pull/2596) splits a serial real-token test file. Both contain prior measurements. Reuse that work rather than creating competing implementations.

### Share the contract producer

The main workflow should select a contract producer when package tasks require artifacts or any sandbox suite runs. Package tasks and sandbox consumers should download `contract-artifacts` from the current workflow run. Persistent caches remain accelerators inside the producer. They do not transport outputs between jobs.

Repository invariants should start independently of compilation. A failed producer must fail the required gate. A legitimately skipped producer must allow package tasks that need no contracts. Standalone sandbox dispatch must retain its own producer. No new package routing or planner JSON fields are necessary.

This change removes duplicate compilation work. It does not promise a 355-second reduction in wall time. Package setup moves behind the producer, and an additional artifact download costs time. Benchmark cold and warm cases separately. Reject the change if the critical path regresses materially without worthwhile compute savings.

Reader: a wallet maintainer reviewing the workflow dependency change.

Question: which jobs produce and consume contract artifacts?

Claim: one producer supplies both consumers while repository invariants run independently.

Type: component flow, one diagram.

![One contract producer supplies package tasks and sandbox suites](ci-friction/contracts.png)

[Edit the contract diagram](ci-friction/contracts.excalidraw.md). Green marks the producer. Amber marks changed consumers. The required gate includes repository, producer, and consumer outcomes.

### Separate results from diagnostic payloads

The ordinary artifact in run 39609815996 contains 1,034,207,208 compressed bytes. Its JSON summary is about five KB. The expiry artifact is about one MB. Artifact size varies greatly by suite failure.

Upload summary JSON, summary Markdown, and suite result JSON as a separate artifact. Keep logs, traces, HTML, and videos in diagnostics. Preserve both uploads on failure and cancellation when the runner survives. A failure to upload diagnostics must not suppress the small result upload.

Keep the existing diagnostic artifact names for compatibility. Do not discard evidence to meet a size target. The result artifact enables routine analysis without retrieving a gigabyte of traces. This review extracted the original summary through ZIP ranges instead of downloading the complete archive.

Reader: a maintainer investigating a slow or failing E2E run.

Question: how can routine analysis avoid large trace downloads?

Claim: small result artifacts support benchmarks independently of diagnostic downloads.

Type: data flow, one diagram.

![Small results and large diagnostics serve different consumers](ci-friction/reports.png)

[Edit the report diagram](ci-friction/reports.excalidraw.md).

### Refine environment ownership through package dependencies

The current planner already follows package dependents and their build dependencies. `.github/**` changes select repository invariants only. Unknown inputs fail open. Preserve these contracts.

Audit `@obsidion/ci-*` dependencies against the services each suite actually starts. The E2E owner currently reaches the backend image package. An image recipe change can consequently select an environment that does not consume that image. Confirm actual consumption before removing an edge. Package-level selection is intentionally conservative.

Do not add wallet source-domain filters to the planner. A frontend file change can affect onboarding, deposits, withdrawals, and migration through shared state. Exact-file test selection requires a maintained behavioral contract, not a hand-written list of screen names.

A local replay of a `zkmoney-api` source change selected web-wallet tests, the frontend build closure, Postgres, and E2E. Inspect test-only dependencies before assuming backend work stays lightweight. This observed plan supports an ownership audit, not an immediate edge deletion.

### Balance suites before increasing runners

Ordinary suites already use a four-lane dynamic queue with longest-first weights. Expiry suites already run on a separate isolated stack. SDK integration already uses four Vitest shards. Eight lanes previously saturated the eight-core runner, according to the current runbook.

The observed `bridge-withdraw-fresh` duration was 176 seconds, but its committed weight is 1,200 seconds. Several newer suites lack weights and run first. These are scheduling hints, not failures. Refresh weights from multiple successful runs with the same runner size and lane count.

Before splitting ordinary E2E across more stacks, account for its 527-second setup observation. More shards repeat sandbox deployment, service startup, browser setup, and wallet builds. A second stack is worthwhile only if saved suite time exceeds setup and queue costs.

Keep expiry ordering and migration isolation. Do not split a stateful test into concurrent fragments without independent accounts, chain time, and lifecycle ownership.

### Decide smoke policy explicitly

The manifest already marks onboarding claim and bridge deposit as canaries. Manual canary dispatch also includes migration. Its total cost therefore exceeds the two ordinary suite durations.

A smoke-first tier can provide early feedback while full affected suites continue. A smoke-only PR gate changes the detection guarantee. Before adopting it, define high-risk paths, full-suite cadence, merge or release gates, failure ownership, and recovery time.

This stack preserves full affected coverage. It does not introduce cached green results or weaken a required gate.

### Evaluate caches as contracts

[PR #1907](https://github.com/aztec-labs-eng/obsidion-wallet/pull/1907) already proposes graph-derived E2E pass markers. Evaluate it against toolchain versions, generated artifacts, environment inputs, runner architecture, suite inventory, and complete dependency closures. Manual full runs must bypass result reuse. Missing or malformed entries must execute tests.

Do not cache chain databases, signer state, PXE stores, or mutable live-network outcomes. Keep exact keys for compiled output. Broad prefix restores belong to immutable package stores with per-object validation, not a compiled wallet directory.

[PR #2340](https://github.com/aztec-labs-eng/obsidion-wallet/pull/2340) illustrates the maintenance risk: a cached build omitted `@oxide/experiments` output. The current `next` files already contain its output-completeness guard. Retain that guard.

## Apply lessons from related repositories

| Source | Observed design | Apply here |
| --- | --- | --- |
| [Oxide E2E workflow at 42cf311](https://github.com/aztec-labs-eng/oxide/blob/42cf311e431450836fc47ad279fbb0bbb9bfe66a/.github/workflows/ci-e2e.yml) | One bootstrap artifact supplies independent consumers. Matrix checks reject omitted suites | Share contracts first. Do not copy its entire workspace artifact without measuring transfer cost |
| [Aztec Node CI at ea00f1b](https://github.com/aztec-labs-eng/aztec-node/blob/ea00f1b0939d034448fce9c16d461a7ea363a992/.github/workflows/ci3.yml) | Thin orchestration delegates execution and distinguishes heavier CI | Keep provider-neutral harness ownership. Define smoke policy before adopting a full-CI label |
| [Aztec Packages bootstrap at 660f5f5](https://github.com/aztecprotocol/aztec-packages/blob/660f5f5b51333d9616b5160931a101b23840789c/bootstrap.sh) | Test commands stream as builds finish. Nightly suites disable test caching | Preserve parallel work outside the shared producer. Keep periodic uncached validation if result reuse lands |
| [ci3 content hashing](https://github.com/aztec-labs-eng/ci3/blob/ee6646c0d188d8e2f63b89e0aeb8251824f3fa94/cache_content_hash) | Content hashes identify reusable work | Prefer input identity over branch or commit keys. Keep pnpm as this repository's graph authority |
| [ci3 result filtering](https://github.com/aztec-labs-eng/ci3/blob/ee6646c0d188d8e2f63b89e0aeb8251824f3fa94/filter_cached_test_cmd) | Result reuse is conditional and exposes skipped commands | Make skipped work visible. Avoid adopting Redis or a second scheduler for this smaller graph |

These are design lessons, not benchmark evidence for wallet speedups. Replacing pnpm and Actions with ci3 would introduce another system without a demonstrated need.

## Benchmark the stack

Collect a baseline before merging. Use the read-only collector from the repository root:

```sh
node .github/scripts/ci-timings.mjs --limit 30 --out before.json
node .github/scripts/ci-timings.mjs --from before.json
```

The collector records the latest completed attempt for each listed run. It paginates jobs and retains step timestamps. It does not download logs, rerun workflows, or change labels. Preserve raw snapshots outside git when they contain routine operational history.

For a controlled comparison, use the same source inputs and runner class. Record the Oxide pin, Aztec version, lane count, plan, attempt, and cache hits. Compare at least three cold and three warm runs when CI capacity permits. Run these through CI rather than recreating the full environment locally.

| Change | Measurement | Acceptance check |
| --- | --- | --- |
| Timing collector | Replay saved API data | Queue and execution remain distinct. Failures and cancellations stay visible |
| Result artifacts | Size and download time | Results contain summaries and every available suite result without traces or logs |
| Shared producer | Compiler count, job seconds, workflow critical path | One compiler owner per main run. Same selected tests and artifact input identity |
| Duration refresh | Lane finish times across successful runs | Shorter ordinary tail without more flakes or changed inventory |
| Capability edges | Replay representative changed paths | Only consumers of the changed package lose environment jobs |
| Result reuse | Cache hit and forced miss matrix | Every input mutation invalidates. Manual full runs execute all selected suites |

For the producer change, target zero duplicate contract compilation steps. Use total job seconds as a compute proxy, not billed cost. Keep median wall-time regression below 60 seconds in paired warm runs. Investigate any p95 regression above 120 seconds before merge. These thresholds are proposed review criteria, not measured results.

For rank 1, track first-attempt suite failures by test identity and source SHA. Do not count rerun success as proof of a fix. Compare unrelated branches only after accounting for their base revisions.

Run focused planner, gate, artifact, and timing tests locally. Validate workflow syntax. Do not run the full sandbox locally for this investigation. The draft stack still needs targeted CI dispatch before merge because `.github/**` edits do not select environment suites automatically.

## Review and merge the draft stack

The bottom PR contains this investigation, editable diagrams, the baseline, and the timing collector. The next PR adds independent E2E result artifacts. The top PR shares contract production and keeps standalone sandbox dispatch functional.

Each PR is a draft. The stack does not apply `ci-draft` without explicit approval. Use `gh stack rebase` and `gh stack push` for updates. Review the existing reliability and caching PRs separately.

Acceptance requires unchanged affected-suite selection, failure propagation through `gate`, independent repository invariants, exact-run artifact downloads, and manual sandbox fallback. Public export overlays and their build mechanism are outside this stack.

### Diagram review

Contract diagram: the producer receives visual emphasis. Repository invariants stay because their independent path is part of the claim. Both consumers use the producer's artifacts.

Report diagram: the small result artifact receives visual emphasis. The diagnostic branch stays because failure evidence must remain accessible. Benchmarks consume results without trace downloads.
