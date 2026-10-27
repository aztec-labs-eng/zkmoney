---
title: CI metrics and benchmark
---

# CI metrics and benchmark

`.github/scripts/ci-metrics/` measures the `CI` workflow (`ci.yml`). The `CI metrics` workflow runs it every Monday and on `workflow_dispatch` for the last 7 days. It posts the Markdown report to the job summary and uploads the snapshot, the JSON summary and the report as the `ci-metrics-<run id>` artifact for 90 days. Every CI change is judged against this output.

## Run it locally

```sh
node .github/scripts/ci-metrics/cli.mjs collect --days 7 --log-sample 10 --out snapshot.json
node .github/scripts/ci-metrics/cli.mjs report --in snapshot.json --git-dir . --git-ref origin/next --json summary.json --md report.md
```

`collect` reads `GH_TOKEN`, `GITHUB_TOKEN` or `gh auth token`. Use `--since` and `--until` with ISO times for a fixed window. `report` only reads the snapshot and git, so a saved snapshot replays exactly.

## Metric definitions

The collector records every completed run created in the window and every job of every attempt. It drops the jobs that a re-run attempt copies from an earlier attempt, because GitHub lists them again with the original timestamps. Runner class comes from the job labels: `ondemand` is on-demand, another `gantry` label is spot, and `ubuntu`, `macos` or `windows` is GitHub-hosted.

A PR run is a `pull_request` run, or a `workflow_dispatch` run on a branch other than `main`, `alpha`, `next` or `v6`. A full run executes both `SDK Integration Tests` and `Web Wallet E2E`. A partial run executes other jobs. A run that executes only the plan and the gate is skipped and is not counted in latency.

- **Latency.** Wall time runs from run creation to the last job's completion, for successful first attempts of full and partial PR runs. Time to first failure ends when the first failed job other than `gate` completes. Time to gate verdict ends when `gate` completes. The critical-path share is how often each job finishes last in a successful full PR run.
- **Cost.** Runner hours are the sum of job execution times, by job and runner class. Waste is the hours in cancelled attempts, failed attempts and re-run attempts. All-disabled hours come from sampled `Web Wallet E2E` logs: a job whose only Playwright results are preflight passes and skipped specs counts as all disabled. The report scales the sampled share to the job's successful hours, so it is an estimate.
- **Reliability.** A failed push run on `next` opens a red span, and the next successful push run closes it. Cancelled runs are ignored. First-attempt failure rate is failed over finished first-attempt executions per job. A flake is a job that failed and later passed on the same SHA, in a re-run or a new run.
- **Queue.** Wait is job start minus job creation, p50 and p90 per runner class. GitHub creates a job when its `needs` finish, so the wait excludes dependency time.
- **Growth.** Test files are tracked `*.test.*` and `*.spec.*` files per package directory, at the last `next` commit before each edge of the window.

Percentiles use the nearest rank.

## Benchmark

Judge each kind of CI change by one primary metric. Report the others only as guards against regression.

| Change | Primary metric | Guard |
| --- | --- | --- |
| Selection, skips, shard removal | Runner hours per PR run | `next` red share |
| Runner class or size | Queue p90 for that class and success p50 of the moved jobs | Runner hours per PR run |
| Parallelism or critical path | Full PR run wall time p50 and p90 | Runner hours per PR run |
| Fail-fast or job order | Time to first failure p50 for failed PR attempts | Full PR run wall time p50 |
| Flake or test fixes | First-attempt failure rate and flaky SHAs of the job | `next` red share |
| Caching or build speed | Success p50 of the changed jobs | Runner hours per PR run |

Follow these rules:

1. Use a before window and an after window of at least 7 full days each. Start both on the same weekday.
2. Start the after window on the day after the change merges to `next`. A PR run measures the change only when its branch contains the merge, so prefer a 14-day after window for PR-run metrics.
3. Compare per-run and per-PR values, not totals. Use runner hours per PR run, hours per PR, and rates. Totals move with PR volume.
4. Give the run and PR counts of both windows. If PR runs differ by more than 25%, say so next to the result.
5. Give the same metric for the two weeks before the before window. Call a difference real only when it is larger than that week-to-week change.
6. Keep both snapshots, so a reviewer can rerun `report` on them.

## Limits

- The artifact holds the history for 90 days. The workflow does not write to a data branch, because that needs a write token on the repository.
- `next` red spans use each run's final conclusion. A failed attempt that a re-run turned green does not count as red.
- A red span that opened before the window starts at the first failed push run inside the window.
- All-disabled detection covers Playwright output only. SDK and Metadata Migration jobs are not scanned.
