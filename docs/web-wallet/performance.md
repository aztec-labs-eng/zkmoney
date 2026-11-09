---
title: Web wallet performance benchmarks
---

# Web wallet performance benchmarks

CI measures three web wallet flows on every pull request and every push to `main`, keeps each run's results in CI3's bench store, and reports a PR's results against its base in the PR's description. The suite only reports: a regression fails nothing.

## The flows

A run is one Playwright test, `packages/web-wallet/perf/flows.perf.ts`, in its own [E2E world](../ci-shared-e2e.md#execution-model): a light node and L1 restored from the world snapshot, with the sandbox's services in-process and fake proofs. Two accounts sign up, one deposits, and then the three measured flows run in order.

| Flow | Starts | Ready when |
| --- | --- | --- |
| Send | The sender types the recipient's tag into the search. | The wallet reports `send_submitted` once the transaction mines. |
| Boot | A signed-in wallet reloads. | The balance has settled and the history is loaded: the later of the `boot:balanceSettled` and `boot:historyAtHead` marks. |
| Sign-in | A wiped browser opens `/enter` and signs in with the passkey. | As for Boot. |

The boot marks are User Timing marks that `createMilestones` in front-core sets as each boot step lands, so a DevTools trace of any wallet shows them too.

## The measures

Each flow reports the same measures. `perf/probe.ts` takes them from outside the page. The wallet's part is the boot marks, its `send_submitted` report and the sdk's `[Perf][ProveTx]` line, which the E2E build prints.

| Measure | Unit | What it is |
| --- | --- | --- |
| `ready` | ms | From the flow's start to its ready point above. |
| `at/<step>` | ms | From the flow's start to a step: the first contentful paint, each boot mark, Sign-in's `home`. |
| `phase/<phase>` | ms | Send only: the transaction's own split, from the sdk's `[Perf][ProveTx]` line. |
| `cpu` | ms | CPU time of the renderer across all its threads, so the page, the PXE and its workers. |
| `blocking` | ms | The sum, over the main thread's long tasks, of each one's time past 50 ms. |
| `peak-memory` | MB | The renderer's peak resident memory. Linux only. |
| `rpc-calls` | count | JSON-RPC calls to every service, a batch's calls counted one by one. |
| `requests` | count | Every request the page and its workers made. |

The bench names are `web-wallet/<flow>/<measure>`, and each value is the median of the measured runs.

## Runs and results

`scripts/perf.sh` runs one profiled run and then `PERF_RUNS` (default 5) measured runs, one after another. The profiled run records a DevTools trace of each flow and warms the worker; its numbers are not counted. `perf/summarize.ts` writes the medians as `bench.json`, the run count as `meta.json`, and each flow's calls by method as `rpc-methods.md`.

In CI the `bench` job of `.github/workflows/ci3.yml` runs `./ci.sh bench` beside the `ci` job. That starts an `m6a.8xlarge` of its own and runs `./bootstrap.sh ci-bench`, which builds the wallet against the world and runs the suite under `ci3/bench_engine` on 8 cores of its own. The suite stops at its first failed run, and leaves the tree with no results. A tree's results go to CI3's cache by tree hash, and `.github/ci3.sh` starts no instance for a tree that has them, on a rerun or with the `no-cache` label too, since `cache_upload` keeps a tree's first results:

- `bench-<tree>.tar.gz`: `bench.json` and `meta.json`, which `ci3/bench_compare` reads.
- `bench-profile-<tree>.tar.gz`: the traces, every run's sample and `rpc-methods.md`.

`ci3/bench_upload` also adds each benched tree to the CI dashboard's bench series. A commit whose tree a PR already benched adds no point there.

## The PR report

On a PR, the `bench-report` job runs `.github/perf-report.sh` after the `bench` job, even a failed one. It is a job of its own so that the token that edits the PR never reaches the bench instance. It compares the PR's tree with the mean of the base branch's last 5 benched commits from the merge base back (`ci3/bench_compare --window 5`), and `.github/scripts/perf-report.mjs` writes the result in the description between two marker lines, `<!-- perf-report:start -->` and `<!-- perf-report:end -->`: inside the Technical section when there is one, else at the end. Each run replaces the section, so an edit inside the markers does not survive the next run. A marker left without its pair is dropped. When the head has no results, a section already there says so, and none is added.

The section is collapsed, and its summary line says how many measures rose past noise. Inside it are a table with one row per flow, showing Ready, CPU, Blocking, Peak memory, RPC calls and Requests, then one line per flow of its steps and phases. Each value reads `value (base, change)`: the PR's median, the base's mean and the change between them. ▲ or ▼ marks a change past noise. For times that is at least 10%, 50 ms and two standard deviations of the base runs, for memory 10% and two standard deviations, and for counts 5%. `ci3/bench_compare` leaves out a measure whose base mean is 0, as it has no percentage. The report reads that as a base of 0, from which any change counts, as long as a time moves at least 50 ms. The last line links this page and the profile archive.

## Finding a hot spot

Download `bench-profile-<tree>.tar.gz` from `https://build-cache.aztec-labs.com/`. Load `profile/<flow>.trace.json.gz` in the DevTools Performance panel or [Perfetto](https://ui.perfetto.dev). It shows the main thread and the workers, with the boot marks on the timeline. `rpc-methods.md` lists the calls each flow made by method. Compare it with the base tree's to find a pass whose calls grow.

For a causal breakdown by wallet method, PXE call and circuit, record the flow with the [wallet profiler](../../packages/web-wallet/src/profiling/README.md#build-modes).

## Running it locally

Build the world and the wallet (`make wallet-dist` from the repository root), then run the suite from `packages/web-wallet`:

```shell
PERF_RUNS=3 scripts/perf.sh
```

The results go to `bench-out/`. Your machine's numbers compare only with other runs on that machine.

## What it does not measure

- Proving: the world's wallet build uses fake proofs, so Send has no `phase/proving`.
- Network latency: the world answers in-process, and the wallet's [performance guideline](../conventions/wallet-architecture.md#performance) asks for timings against the production RPC. The counts and the CPU stay meaningful here, and so do timings compared between runs of the suite.
- First-load asset downloads: the world serves the build from local disk.
