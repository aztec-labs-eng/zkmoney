---
title: Reduce local development friction
---

# Reduce local development friction

Prioritize sandbox ownership and exact-input build reuse. Session evidence shows failed environment recovery and repeated compilation consume more time than small command optimizations.

The Codex agent in the right Herdr pane performed this read-only audit on October 21, 2026. It used the [CI investigation](ci-friction-review.md) as context. It changed no files and ran no builds, tests, sandboxes, or benchmarks.

## Scope the session evidence

The audit inventoried 505 Claude transcript files and all 33 Codex threads. It screened 54 Claude transcripts with repository command references, including 20 parent sessions and 34 subagent transcripts. Some references came from unrelated working directories.

Detailed inspection covered all 11 Claude transcripts with wallet working-directory records and eight historical wallet Codex transcripts. The two current investigations were excluded. Available repository sessions span October 15–21 and concentrate on migration worktrees. Fewer than 50 repository sessions per tool were available in these stores.

Command intervals measure execution, not total session time. Overlapping commands are not added together. A background launch timestamp does not measure background completion. Expected gains below apply to qualifying events, not every edit.

The audit found 308 historical Codex sleep calls requesting about 4.34 hours. Much of that time accompanied CI monitoring. It is waiting time, not local build CPU consumption or independently recoverable time.

## Rank the changes

| Priority | Proposal | Expected saving per qualifying event | Evidence and limit |
| --- | --- | --- | --- |
| 1 | Give each sandbox an owner and supervise its process tree | Avoid up to five minutes of startup timeout, plus unmeasured recovery | Historical enclave startup waited 300 seconds. Proxy health could pass while dependent RPC hung |
| 2 | Reuse the existing Noir object cache for local builds | Budget 2–4 minutes on a broad unchanged compiler hit, before restore overhead | Four complete contract commands took 295, 298, 309, and 348 seconds. Those totals include dist propagation, which normal local builds still need |
| 3 | Make repeated TypeScript builds incremental and safe for active readers | Budget 15–50 seconds per unchanged closure | Warm `build:web-deps` runs took 25–53 seconds. One sequence traversed overlapping SDK, frontend, backend, and tooling closures in 141 seconds |
| 4 | Add one worktree bootstrap and diagnostic command | Avoid 30–110 seconds when it prevents a doomed build | Missing tools, wrong pins, missing artifacts, and incomplete submodules failed after 32–95 seconds |
| 5 | Share one isolated resolver and relayer build producer | Avoid one overlapping 71–166 second install/build phase on cold inputs. Wall-time saving remains unmeasured | Both wrappers compile overlapping dependencies. Existing parallel execution reduces the possible elapsed-time saving |
| 6 | Fix timestamp-sensitive unit failures and retain complete first-run output | Avoid 50–120 seconds per unnecessary full-suite rerun | A front-core run failed one timestamp assertion among 2,881 tests in 52.83 seconds. Separate web-suite reruns took 118 and 106 seconds |
| 7 | Use verified immutable generation bundles for fresh worktrees | Avoid a roughly five-minute source build when an exact bundle is available | Migration worktrees already contain bundle fetch and verification commands. Downloads and changed bundle inputs reduce the saving |

These are planning estimates from observed command costs. The audit does not establish long-term frequency or total weekly savings. Most savings overlap. A verified bundle, for example, can remove the same compilation that a local object cache would avoid.

## Preserve correctness at each boundary

Sandbox ownership requires an instance identity, checkout, chain identity, ports, PIDs, and supervised descendants. Teardown must stop only owned processes. Readiness must cover the dependent RPC that callers actually use. Validate that one instance cannot adopt or stop another.

Current startup already overlaps independent work and waits for launcher steady state. Preserve those improvements. [`sandbox-down.sh`](../scripts/dev-env/sandbox-down.sh) still uses broad process matching, and [`sandbox-up.sh`](../scripts/dev-env/sandbox-up.sh) uses fixed ports. Separate “resume this environment” from “create a fresh chain” before changing defaults.

Use [the existing Noir cache](../.github/scripts/noir-cache.mjs) rather than inventing another key scheme. Validate complete hits, one-contract changes, shared dependency changes, and compiler-pin changes. Restore generated TypeScript and artifact outputs together. Compile only misses, then preserve required local dist propagation.

[`build_contracts.sh`](../scripts/build_contracts.sh) already supports `SKIP_CONTRACTS_DIST_REBUILD=1`. The CI artifact producer can use that option because it publishes source artifacts. Normal local builds must keep the tail when callers need fresh compiled outputs. Treat the 295–348 second command totals as upper bounds on compiler-only savings.

Incremental TypeScript builds must detect deleted sources and missing outputs. They must not expose partly replaced dist trees to running services. Start with one package, retain an explicit clean path, and test invalidation before extending the mechanism. Keep package tasks atomic.

The [resolver wrapper](../packages/tooling/sandbox-env/resolver-service/run.sh) and [relayer wrapper](../packages/tooling/sandbox-env/oxide-relayer/run.sh) deliberately isolate their module realm. Mixing Yarn and pnpm dependencies caused runtime identity checks to fail. A shared producer must retain that isolation. Prefer an upstream supported artifact or build seam. Keep service databases separate from reusable outputs.

A timestamp mismatch can indicate either a test-model error or incorrect production behavior. Reproduce the intended guarantee before changing the assertion. Preserve complete first-run results, rerun the failing file, then run the canonical suite once.

## Distinguish historical resource pressure

The October 19 session records exhausted swap, kernel OOM kills, and earlyoom intervention on a machine with approximately 30 GiB RAM. Enclave descendants disappeared while proxies remained alive.

The audit's current snapshot shows approximately 60 GiB RAM, 47 GiB available, and 1.1 GiB used in `/tmp`. It does not show current memory exhaustion. Exit 137 alone does not establish OOM.

Monitor process ownership and peak memory during the next controlled build. Do not add sandbox concurrency merely because current free memory looks sufficient.

## Verify gains with small comparisons

Use saved command results to establish a baseline before running new workloads. For each implementation, compare the same source inputs, toolchain pin, and machine. Record cold versus warm inputs and concurrent workloads.

Accept local Noir reuse only when artifacts match a source build and all invalidation cases rebuild. Accept incremental TypeScript only when missing outputs regenerate and deleted modules disappear. Accept sandbox supervision only when a failed startup leaves no owned descendants and another instance survives.

Keep private session transcripts in the local stores. This report contains aggregate findings and repository code references, not transcript dumps or credentials. The agent's complete response remains in the right Herdr pane.
