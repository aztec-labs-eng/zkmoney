---
title: CI test tiers
---

# CI test tiers

A pull request runs a smoke E2E tier plus every package task and environment suite its diff selects. The complete web E2E inventory runs after merge, every night, and on request. This document records the measured problem, the policy, how a regression that the PR tier misses is caught and owned, and the stack that implements it.

It builds on [`ci-friction-review.md`](https://github.com/aztec-labs-eng/obsidion-wallet/blob/db/ci-friction-evidence/docs/ci-friction-review.md) (draft stack #2768–#2770). That review ranks a smoke-only gate as option 8 and lists the policy questions this document answers. Its timing collector, result artifacts and shared contract producer are independent of this work and stay in their own stack.

## Baseline

The sample is the 80 most recent completed `CI` runs on October 25, 2026 (07:04–20:32 UTC). Wall time runs from run creation to the last job's end, so it includes queueing. Runner-minutes sum every job's execution. The plan job's `direct packages` line classifies each PR run.

| PR diff class | Runs | Median wall | Median runner-minutes | Green |
| --- | --- | --- | --- | --- |
| web-wallet only | 26 | 31.0 min | 86 | 7 |
| front-core, no sdk | 16 | 34.8 min | 141 | 2 |
| sdk or contracts | 6 | 38.5 min | 197 | 0 |
| no product package | 12 | 17.9 min | 97 | 8 |

71 of the 80 runs ran the complete web E2E inventory. Its three jobs dominate the critical path:

| Job | Median duration | Failed |
| --- | --- | --- |
| Web Wallet E2E (ordinary) | 24.4 min | 10 of 71 |
| Web Wallet E2E (expiry) | 21.7 min | 0 of 71 |
| Web Wallet E2E (migration) | 20.2 min | 49 of 71 |
| Metadata Migration (5 modes, longest) | 13.0 min | 0 of 39 |
| SDK Integration Tests (4 shards, longest) | 11.3 min | 0 of 23 |
| Declared package tasks | 10.7 min | 6 of 71 |

Two facts follow. First, every web-wallet change pays about 25 minutes for 32 suites, whatever it touched. Second, 48 of the 54 red runs failed only in sandbox jobs, and the migration suite failed on `v6` pushes too. A PR author cannot fix that failure, but it blocks their `gate`.

## Tiers

| Tier | When | Web E2E | Metadata migration |
| --- | --- | --- | --- |
| `pr` | `pull_request`, and `ci-draft` dispatches | The canary suites, plus the suites the [coverage map](#coverage-map) selects. Without a map, every suite whose spec file the diff changes. | `settlement` |
| `full` | push to `main`/`alpha`/`next`/`v6`, `merge_group`, the nightly run, manual dispatch, a PR labeled `ci-full` | The complete inventory: ordinary, expiry and migration. | Every mode, adding `two-rollup-frozen` and `v5-frozen` |

Only these two suites change between tiers. Package tasks, Postgres, SDK sandbox, FPC and front-core anvil keep their existing graph selection in both tiers. Every environment suite, metadata migration included, still runs only when the diff reaches its `@obsidion/ci-*` owner.

Metadata migration is in the PR tier's scope because the web E2E change alone moves the critical path onto it. A replay of last week's front-core PRs ends on a metadata-migration job in 55 of 67 runs. `frozen-source`, the slowest mode, runs a median 12.9 minutes after a median 3.6-minute queue.

![Median job timeline for last week's front-core PRs: frozen-source ends last at 17.5 minutes; the kept modes end with the smoke job near 13](ci-test-tiers/metadata.png)

[Edit the diagram](ci-test-tiers/metadata.excalidraw).

The canaries are the manifest entries marked `canary`: `onboarding-claim` and `bridge-deposit`. Together with the stack bring-up and preflight they exercise account creation, the backend services, the L1 bridge and the relayers.

![A PR without ci-full runs the canaries plus its changed suites unless its diff reaches every suite; other events run all 30](ci-test-tiers/tiers.png)

[Edit the diagram](ci-test-tiers/tiers.excalidraw).

### Diff-scoped suites

`packages/e2e-harness/src/ci-matrix.mjs` maps a changed file to a suite by identity: a changed spec selects its own suite. A changed ordinary spec joins the smoke stack. A changed expiry spec selects the whole ordered expiry group, because those suites share chain time. A changed migration spec selects the migration job. This is not domain routing. No product source file maps to a suite.

### Automatic full tier on a PR

`ci.yml`'s tier step asks `ci-matrix.mjs full-reason` about the plan. A PR gets the full tier, for both suites, without a label when:

- the plan selects the whole graph: a workspace-global input, an unknown input that fails open, or an unestablished diff;
- the diff changes E2E infrastructure: the harness package, the sandbox bring-up scripts under `scripts/dev-env/`, the fixture coordinator under `packages/sdk/test/shared-stack/`, the SDK test helpers under `packages/sdk/test/utils/` that the relayer suites import, or a file under `packages/web-wallet/e2e/` that is not a scheduled spec;
- the diff moves the Oxide pin (`vendor/oxide`), which changes the runtime under every suite.

Any other PR can opt in with the `ci-full` label. Use it for a change whose risk the canaries do not cover, such as expiry logic, a migration step, or a fee change.

### Visible deferral

The `E2E Suite Map` job writes the selected and deferred suites to its job summary. The gate stays the single required check and still reports every job that ran. Nothing is retried or allowed to fail.

## Missed regressions

A regression the PR tier misses appears in the next `full` run on the target branch:

1. Every push to `next` and `v6` runs the full tier, as today.
2. `ci-nightly.yml` dispatches the full tier on `next` and `v6` at 03:17 UTC. It sets `cold`, so both contract producers compile every Noir contract without the prefix-restored package store, and every sandbox job builds the package `dist` chain without its cache. A stale cached artifact cannot hide. A cold run plans the complete graph, even when an open PR heads the branch. Its sandbox and Postgres workflows use their own concurrency groups, so it and a push to the same branch do not cancel each other.
3. When a full push or dispatch run on `next` or `v6` finishes red, `report-full` in `ci.yml` opens one issue per branch labeled `ci-full-red`, or comments on the open one. The comment names the failed jobs, the run, and the commits since the last green nightly run, and mentions every author in that range. A push run plans only its diff, so it never marks that range. The next green full run that ran every environment suite, on a commit that contains every red commit the issue records, closes the issue. A green push that skipped a suite, such as a docs-only push, leaves it open. So does a nightly run that started before the red push landed. One reporter per branch runs at a time.

![A merged PR reaches a full run on push and the cold nightly run; a red result opens a ci-full-red issue that the commit authors triage](ci-test-tiers/catch.png)

[Edit the diagram](ci-test-tiers/catch.excalidraw).

Ownership: the authors that the issue comment mentions own the triage. Proposed recovery target: fix or revert within one working day.

## Coverage map

The PR tier selects web E2E suites by the specs a diff changes. A change to product code selects no suite of its own. The coverage map records which source files each suite executes, so a later selector can follow product changes to the suites that run them. Nobody edits the map by hand.

The nightly run sets `coverage`. With it:

1. The shared-stack build emits hidden source maps (`E2E_COVERAGE=1` in `vite.config.ts`).
2. The harness gives each lane's Chromium its own debugging port. `global-setup.ts` attaches `coverage-collector.ts` to it as a second CDP client, so specs need no fixture. The collector follows every page, frame and worker. It takes V8 function coverage every second and whenever a frame starts loading, because a navigation discards the old document's coverage.
3. After the run, `coverage-map.mjs capture` resolves the executed bytes through the bundle's maps, and through a workspace package's own `dist` maps, to repository source files.
4. The `E2E coverage map` job merges the captures into the branch's previous map and uploads it as `e2e-coverage-map-<branch>` for 30 days. The job is outside `gate`.

Each suite entry records its files, the commit and the capture time. A passed suite replaces its entry. A failed suite stops at its first failure, so its capture only adds files to the old entry, and the entry keeps its old commit. A suite with no capture keeps its old entry. `lastRun` records what each suite did in the latest run. The map's `captured` time is the last run in which any suite captured coverage.

The map does not cover:

- the three SDK relayer suites, which run in Node;
- the migration suite, which runs outside the shared harness;
- backend services and other code that runs outside the browser;
- code that runs in the last second before a target closes.

A selector must treat those as unknown and fail open. It must not skip a suite on the map alone until a shadow comparison against full runs has measured its misses.

### Coverage selection

`ci.yml`'s plan job downloads the newest map for the base branch, or for `next` when the base has none. `ci-matrix.mjs coverage` then selects suites for the diff:

- A changed spec selects its suite.
- A changed source file selects every suite whose entry lists it.
- Documentation, repository-only inputs such as `.github/**`, and unit test files select nothing.
- Any other changed file fails open to the full inventory. This covers a file no suite executed, Noir sources, and backend code.
- A Playwright suite without an entry from the last 14 days always runs.
- The SDK relayer suites run when the plan affects `@obsidion/sdk`.
- No map, or a `full-reason` from the tier rules, selects the full inventory.

The PR tier's web E2E smoke runs the canaries plus this selection. A selection that fails open runs the complete web E2E inventory, but leaves the metadata-migration tier unchanged. Without a map, smoke selects by changed specs. The `E2E Suite Map` summary shows the selection and the suites that ran.

On a full run with a diff, such as a push to `next`, the `E2E coverage miss check` job compares the selection with the suites that failed. A failed suite that is neither selected nor a canary is a miss. The job lists it in its summary and adds a warning annotation. A rerun counts only each suite's latest result. When a suite has no result, the summary says the comparison is incomplete. The job is outside `gate`.

On a full run with a diff, such as a push to `next`, the `E2E coverage miss check` job compares the selection with the suites that failed. A failed suite that is neither selected nor a canary is a miss. The job lists it in its summary and adds a warning annotation. The job is outside `gate`.

Merge this selection only after it meets the [enforcement rule](#enforcement-rule) and the fallback rate leaves a saving worth taking. Until the merge queue exists, the miss check and the nightly run are the only protection against a miss.

### Selection guards

Every comparable coverage-based selector adds these guards. The selection applies them in `ci-matrix.mjs`:

- **Stale map.** The map's `captured` time is the last run in which any suite captured coverage. A map older than 7 days fails open to the full inventory, and the summary gives its age. `COVERAGE_MAP_MAX_AGE_DAYS` changes the cutoff. A map with no capture time also fails open.
- **Inputs coverage cannot see.** Some inputs change what a suite runs on without executing in the browser. A change to one of them fails open, and the summary names the rule. The tier rules already cover the harness, sandbox bring-up in `scripts/dev-env/`, the Playwright config and the Oxide pin. The selection adds env files, Noir sources and contract artifacts, the Vite config, feature-flag defaults in `src/config/features.ts`, and `packages/tooling/sandbox-env/`. This list names inputs the map cannot measure. It does not route product paths to suites.
- **Previous failures.** On a pull request, the selection adds every suite that failed on the newest earlier run of the same branch. Each shard uploads its suite results as a small `e2e-suite-results-<shard>-<attempt>` artifact for this. When none of the last five runs left results, the summary says so and adds nothing.
- **Hot files.** A changed file that at least 90% of the measured Playwright suites executed is hot. The summary names it as the cause of a near-full run. The suites that run do not change.

### Enforcement rule

The selector may skip suites only after the miss check sees no misses across at least 20 qualifying full runs. A qualifying run has a measured selection that did not fail open, complete suite results, and at least one failed suite. A run with no failure cannot show a miss, so it does not count. The miss check's summary says whether the run qualifies. A qualifying run also adds a `Coverage selection sample` notice annotation with its failure and miss counts, so the runs can be counted from the check annotations.

## Decisions for David

These choices change what protects `next`. Each has a recommendation, and the stack implements that recommendation.

| Decision | Recommendation | Reason |
| --- | --- | --- |
| Does the full tier gate merge? | Not yet. Run it after merge and track failures in the `ci-full-red` issue. | Today the full inventory is green on 14 of 62 PR runs. Gating merge on it blocks every merge on failures the author does not own. |
| Merge queue | Add the `merge_group` trigger now. Enable the queue on `next` once the full tier is green on most nightly runs for two weeks. | The trigger is inert until the queue exists. Then the queue makes the full tier a merge gate without another CI change. |
| Canary set | Keep `onboarding-claim` and `bridge-deposit`. | They are the manifest's existing canaries and cover onboarding and the bridge. |
| Auto-full paths | Whole-graph plans, E2E infrastructure, the Oxide pin. | Each one changes what every suite runs on. |
| Metadata modes on PRs | `settlement`. The source variants run after merge. | `frozen-source` alone adds about four minutes to most front-core PRs. A PR that changes the migration path can use `ci-full`. |
| Recovery target | One working day. | Short enough that a red `next` does not mask a second regression. |

## Stack

| PR | Change | Lands alone because |
| --- | --- | --- |
| 1 | Add the `pr`/`full` tier, smoke matrix, changed-suite selection, `ci-full` label, `merge_group` trigger and this document. | Push and dispatch runs keep the complete inventory. |
| 2 | Add the nightly full run on `next` and `v6` without the Noir package store, and the `ci-full-red` issue. | It adds coverage and reporting. It removes nothing. |
| 3 | Run only the settlement metadata-migration mode on the PR tier, and apply the full-tier fallback to the whole tier. | Push, nightly and dispatch runs keep every mode. |
| 4 | Record the coverage map on the nightly run. | It only measures. No run selects suites from it yet. |
| 5 | Compute the coverage selection on every run in shadow mode, and report misses on full runs. | It reports only. The suites that run do not change. |
| 6 | Run the coverage selection on the PR tier. | Merge it only after the shadow runs measure it. |

Throwaway PRs on top of the stack measure each diff class against the baseline above. The [results](#measured-impact) section records them.

## Measured impact

Pending the throwaway runs.

## Not in scope

- Sharding, result reuse (#1907) and compile concurrency. These shorten the full tier and are ranked in the friction review.
- Fixing the red migration suite. The `ci-full-red` issue makes it visible and owned.
- A PR-tier subset of the SDK sandbox shards. After this stack they set the critical path for most sdk PRs, but every shard covers distinct tests, so a subset needs its own selection rule.
