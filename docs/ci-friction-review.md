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

Execution measures `started_at` through `completed_at`, including setup and uploads. Queue measures job creation through start. Dependency waits occur outside that queue measurement. Failed steps and runner losses can distort maximum execution. GitHub reruns can reuse job timestamps whose creation follows their recorded start. Use complete first-attempt records for queue comparisons. Mixed-sample queue summaries remain diagnostic only.

Successful contract compilation steps took a median 408 seconds in the sandbox producer and 355 seconds in package CI. Both workflows restore the same Noir store and compile concurrently. The medians are separate observations, not a paired estimate of savings.

Successful ordinary E2E steps took a median 1,428 seconds across eight runs. The dependency build took a median 104 seconds across 17 runs. Playwright system dependency installation took a median ten seconds. Replacing apt installation is therefore a lower priority than suite reliability and sandbox setup.

One successful workflow took 190 minutes from creation through its last update. Its job execution total was about 241 minutes. Workflow elapsed time includes dependency waits, queueing, and possible rerun history. It is not a test duration. [Inspect the run](https://github.com/aztec-labs-eng/obsidion-wallet/actions/runs/39584731642).

## Rank proposals by CI latency

This follow-up ranks changes by feedback latency, effort, and confidence. The earlier stack mainly reduces compute and investigation cost. The proposals below are not implemented by that stack.

The follow-up reads eight successful ordinary logs and six expiry logs. It separates v5 from v6. Six complete first-attempt runs support gate replay. Failed-job reruns remain useful for suite timings but do not enter gate replay. [The evidence](ci-friction/latency-evidence.json) includes job links, suite durations, compiler tails, and model inputs.

| Priority | Proposal | Expected timing gain | Conditions and confidence |
| --- | --- | --- | --- |
| 1 | Land the existing balance reliability fix, then address other repeated failures | Avoid one 25–40 minute rerun per eliminated incident. Zero gain on an already successful run | High confidence in rerun cost. Failure-rate reduction remains unmeasured. Coordinate with #2765 |
| 2 | Skip unused dist propagation in the contract producer | About 1–1.5 minutes off the critical path on compilation misses. Zero on a complete Noir hit | High confidence. The observed removable tails are 66 seconds on v5 and 94 seconds on v6 |
| 3 | Split ordinary and expiry E2E together across two stacks each | Budget 3–5 minutes off a full successful gate. Fixed-duration replay gives 2.8–5.8 minutes | Medium confidence. Requires spare runner capacity and independent stacks. Adds setup and runner cost |
| 4 | Compile independent Noir packages with two bounded workers | Budget an additional 1–2.5 minutes on broad compilation misses. Little gain for one changed contract | Medium-low confidence. Ideal replay overstates gains if the compiler already saturates CPU or memory |
| 5 | Prioritize the two canaries within the existing ordinary pool | Canary results arrive 11–13 minutes earlier in replay. Successful gate time changes by roughly minus eight to plus seven seconds | Medium confidence. This is an early signal, not an earlier green gate. Every successful run keeps full coverage |
| 6 | Prepare isolated runtime outputs before service startup | Budget 30–90 seconds off cold E2E setup. Near-zero gain when both runtime caches hit | Medium-low confidence. Preserve module isolation and join build processes before starting services |
| 7 | Review exact-input E2E result reuse through #1907 | Full hits model 9–15 minutes off the gate. Source changes that invalidate the result gain nothing | Medium confidence in the upper bound, low confidence in hit frequency. Other suites remain the gate floor |
| 8 | Use a smoke-only gate for explicitly permitted PR classes | Approximately 10–14 minutes on ordinary-suite execution alone. Total gate gain depends on remaining suites | Policy option, not the recommendation. It defers expiry and migration coverage and needs an explicit decision |
| 9 | Refine real environment ownership through graph packages | Zero defensible general saving today. A narrowly separated capability can avoid its full duration when genuinely irrelevant | Investigate consumption first. Do not delete valid edges or add source-domain routing |
| 10 | Refresh duration weights | Only 2–12 seconds off the ordinary phase in replay, often capped further by expiry | High confidence that this is a small optimization. Do not prioritize it over structural work |

### Remove the unused producer tail

[`scripts/build_contracts.sh`](../scripts/build_contracts.sh) runs `pnpm build:contracts` after producing source artifacts. That closure also builds the Oxide adapter. The producer uploads only `packages/contracts/src/artifacts/target`. Its consumers build their own TypeScript outputs.

Set the existing `SKIP_CONTRACTS_DIST_REBUILD=1` option only in the artifact producer. Keep normal local builds unchanged. Compare the uploaded file inventory and content before and after. Confirm each consumer still builds or restores its own dist closure.

The [v5 producer log](https://github.com/aztec-labs-eng/obsidion-wallet/actions/runs/39578199749/job/119173182168) spends 66.45 seconds on that tail. The [v6 producer log](https://github.com/aztec-labs-eng/obsidion-wallet/actions/runs/39607735566/job/119248433861) spends 93.91 seconds. This is a direct latency opportunity beyond #2770's current implementation.

### Split both E2E bottlenecks

Ordinary suites already share four lanes. Expiry suites run serially on a separate stack. Two independent ordinary stacks retain four lanes each. Two expiry stacks retain exclusive sequential execution within each stack. Migration keeps its existing isolated stack.

The model keeps measured suite durations, setup, queue delays, and other job completions fixed. It assigns ordinary work to the earliest available lane. It recomputes the required gate from the latest remaining job. It does not assume that eight lanes on one eight-core runner become faster.

| Run | Aztec cohort | Ordinary phase saved | Gate saved with ordinary split only | Gate saved with both groups split |
| --- | --- | --- | --- | --- |
| [39478326312](https://github.com/aztec-labs-eng/obsidion-wallet/actions/runs/39478326312) | v5 | 296 s | 251 s | 296 s |
| [39451745580](https://github.com/aztec-labs-eng/obsidion-wallet/actions/runs/39451745580) | v5 | 307 s | 58 s | 307 s |
| [39463337598](https://github.com/aztec-labs-eng/obsidion-wallet/actions/runs/39463337598) | v5 | 348 s | 22 s | 348 s |
| [39607735566](https://github.com/aztec-labs-eng/obsidion-wallet/actions/runs/39607735566) | v6 | 313 s | 63 s | 313 s |
| [39603923732](https://github.com/aztec-labs-eng/obsidion-wallet/actions/runs/39603923732) | v6 | 310 s | 41 s | 310 s |
| [39579910038](https://github.com/aztec-labs-eng/obsidion-wallet/actions/runs/39579910038) | v6 | 169 s | 169 s | 169 s |

Expiry splitting alone removes about six minutes from that job, but ordinary still gates these runs. Do not add the two phase savings together. The combined gate gain has a median near five minutes in this model.

Each extra stack repeats startup and tool setup. Budget roughly 10–25 additional runner-minutes per full run before measuring. Queueing can erase the latency benefit. Separate stacks also change block progress and contention, so the replay is not a benchmark.

Accept only after paired CI runs show a median improvement of at least three minutes without missing suites, new failures, or unacceptable queue growth. Keep assignment in the typed suite inventory and harness. Preserve the package graph's authority over environment selection.

### Bound compilation concurrency

The contract script compiles packages in a serial loop. The inspected broad-miss logs spend approximately four–six minutes before the dist propagation tail. Two workers can overlap independent packages, but each compiler may already use multiple cores.

Separate per-package compilation from shared finalization. Seed dependencies once. Give each worker distinct outputs. Serialize verification-key updates to shared core constants. Write the aggregate stamp only after all required packages succeed. Preserve each contract's compiler flags and artifact identity.

Benchmark one and two workers on the same eight-core runner. Compare wall time, peak memory, artifact hashes, and failure propagation. The 1–2.5 minute budget excludes the separate dist-tail saving. Do not run the existing top-level script concurrently without this separation.

### Report smoke results earlier without reducing coverage

Current longest-first scheduling puts onboarding claim near the queue's end. Replaying canary priority makes both canaries finish after 111–137 seconds of ordinary execution. Their current modeled completion is 808–901 seconds across the inspected runs.

Use the existing stack and lane pool. Publish a harness checkpoint when both canaries finish, then continue the complete ordinary inventory. The checkpoint can appear in logs before the final report. It is not a separate green required check.

A separate smoke runner repeats setup. A smoke-only gate defers coverage. Neither change follows automatically from prioritizing canaries. If early failure termination is desired, define it separately and retain complete reports for the suites that ran.

### Overlap pure runtime preparation with deployment

Cold resolver and relayer wrappers each install and compile an isolated vendor closure. One v6 diagnostic reports Yarn installation times of 66 and 59.6 seconds, then build phases of 27.7 and 29.3 seconds. Those operations already overlap partly, so their sum is not a wall-time saving.

The relayer already exposes `--build-only`. The resolver needs an equivalent build boundary. After generated Noir prerequisites exist, prepare pure runtime outputs while chain deployment runs. Wait for preparation before the service launcher can invoke either wrapper. Keep all signing and mutable databases outside preparation.

Warm v5 runs already hit both caches and complete setup in 191–194 seconds. Several cold v6 runs take 525–567 seconds. The v6 deployment itself also takes longer. Do not attribute that whole difference to runtime compilation or promise a four-minute cache improvement.

### Bound cache and selection gains

Reusing every web E2E result removes 8.8–15.5 minutes from the six replayed gates. It does not remove the whole 20–30 minute web job from gate latency, because package and other environment jobs remain. A conservative planning range is 9–15 minutes on complete hits and zero on misses.

The #1907 proposal hashes the E2E dependency closure, shared repository inputs, and selected specs. Ordinary wallet source edits invalidate all web groups. An ordinary-spec-only edit can reuse expiry, but ordinary still gates. An expiry-only edit can reuse ordinary and migration. Do not assume high reuse on normal feature commits.

A fresh local plan shows `packages/backend/Dockerfile.service` already selects repository invariants only on this `next`. The older #1907 description discusses a broader graph. That specific optimization is already absent here and contributes zero expected saving.

A `zkmoney-api` event-route change still selects wallet canonical tests and full E2E. Wallet tests import the API contract and the sandbox starts the real API. Those are genuine relationships. A smaller environment owner requires a separate behavioral test seam before it can safely narrow selection.

### Combine the proposals without double counting

For broad cold misses, budget about 5–9 minutes of gate reduction from removing the dist tail, bounded compilation, and coordinated E2E splitting. This is a planning range, not a benchmark. It assumes adequate runner capacity and unchanged suite timing.

For warm builds, the compiler changes save little. Coordinated sharding remains the main proposed clean-run gain, around 3–5 minutes. Runtime preparation adds a possible 30–90 seconds only when its outputs are cold and remain on the critical path.

Reliability fixes save a whole additional attempt when they prevent a failure. Result reuse applies to exact hits. Smoke checkpoints improve early feedback. These gains use different denominators and must not be added to every PR's expected improvement.

Start with the producer tail and existing reliability work. Benchmark two-worker compilation next. Add coordinated E2E shards only if the measured latency improvement justifies their extra capacity.

## Preserve the existing design constraints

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

Audit `@obsidion/ci-*` dependencies against the services each suite actually starts. Backend image recipes already avoid environment selection on this `next`. Other backend packages supply real services to the sandbox. Confirm actual consumption before removing an edge. Package-level selection is intentionally conservative.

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

## Compare the local session audit

The agent in the right Herdr pane completed the requested local investigation. It screened 54 Claude transcripts and inventoried all 33 Codex threads. Detailed inspection covered all available wallet sessions: 11 Claude transcripts and eight historical Codex transcripts from October 15–21.

Its highest priorities are sandbox ownership and local Noir reuse. Avoiding a failed startup can save a five-minute timeout. Exact-input compiler reuse could save 2–4 minutes on qualifying unchanged builds. Incremental TypeScript could save 15–50 seconds per repeated closure. These estimates require implementation benchmarks and do not apply to every edit.

Read the [ranked local investigation](local-development-friction-review.md) for sampling limits, seven proposals, and acceptance criteria. It distinguishes historical OOM evidence from the currently healthier machine. No local builds or tests ran for that audit.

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
