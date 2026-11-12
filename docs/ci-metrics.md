---
title: CI metrics in Grafana
---

# CI metrics in Grafana

After each completed attempt of the `CI3` workflow, `.github/workflows/ci-metrics-export.yml` reads that attempt from the GitHub API and sends OTLP log records to the shared collector `https://otel.aztec-labs.com`, which writes them to the shared Loki. The exporter is `@obsidion/ci-exporter`; `packages/tooling/ci-exporter/src/records.mjs` defines the fields.

Each attempt sends one `ci.run` record, one `ci.job` record per job that got a runner, and one `ci.cache_usage` record. A `ci.job` record's `runner_lost` is true when GitHub reported that the job's runner lost communication mid-job, as after a Spot reclaim or a Gantry termination. `ci.run` and `ci.job` records of a PR run carry `pr_draft`, the PR's draft state when the export ran, so dashboards can show or hide draft runs. A record's body is JSON. Run and job records are timestamped at the attempt's completion, and the cache record when it was read. Query them with `{project="zkmoney", service_name="ci-exporter"} | json`. The labels follow the contract in `aztec-labs-eng/aztec-observability` (`docs/metric-labels.md`). Another repository reuses `service.name=ci-exporter` under its own `project`. `self_hosted_s` is 0 for a CI3 run, because GitHub does not report CI3's EC2 build instances.

CI3 reports those instances itself. `bootstrap_ec2` sends one `ci.instance` record per instance straight to the collector, under `service.name=ci3`: the instance type, `spot` or `ondemand` lifecycle, `instance_s` from the request to the end of the run, and `evicted`. Query them with `{project="zkmoney", service_name="ci3"} | json`. Dashboards estimate cost from `instance_s` and an hourly rate. A failed send loses that record, because nothing resends it.

When a PR merges, `.github/workflows/pr-metrics-export.yml` sends one `pr.merged` record under `service.name=pr-exporter`, timestamped at the merge. The record carries `pr_number`, `base_branch`, `author`, `open_s` from the PR's creation to its merge, `commits`, `changed_files`, and GitHub's `additions` and `deletions`. `code_additions` and `code_deletions` leave out lockfiles. Query the records with `{project="zkmoney", service_name="pr-exporter"} | json`. A PR that merges into another PR's branch also sends a record, and the PR that later carries those lines to `main` counts them again, so dashboards filter on `base_branch`. The workflow runs from the PR's base branch, so a base branch that predates the workflow sends nothing.

Loki keeps 30 days and answers at most one day per query, so dashboards plot day-by-day series.

## Setup

1. Get the shared ingestion key from the `aztec-observability` maintainers and store it as the repository secret `CI_OTEL_TOKEN`. Without it, the workflow warns and sends nothing.
2. Optional repository variables: `CI_OTEL_ENDPOINT` (default `https://otel.aztec-labs.com`) and `CI_OTEL_PROJECT` (default `zkmoney`).

## Re-sending

The exporter retries each failed request a few times. If the export still fails, re-send the attempt by running the workflow by hand with `run_id` and `run_attempt`. Set `dry_run` to print the records without sending them. All records share one Loki stream, and Loki refuses a record more than an hour older than the newest record in that stream. A re-send therefore works only for an attempt that completed less than an hour before the newest exported attempt.

## Backfilling merged PRs

Run `CI — PR metrics export` by hand to send the PRs merged in the last `backfill_hours`. Loki rejects a record older than 168 hours. The backfill writes to its own stream, `deployment_environment_name="backfill"`, because the stream that the merges write to refuses a record more than an hour older than its newest. A PR in both streams has two records, so dashboards count each `pr_number` once. A second backfill can add only PRs merged after the newest PR of the first.
