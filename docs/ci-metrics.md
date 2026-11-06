---
title: CI metrics in Grafana
---

# CI metrics in Grafana

After each completed attempt of the `CI3` workflow, `.github/workflows/ci-metrics-export.yml` reads that attempt from the GitHub API and sends OTLP log records to the shared collector `https://otel.aztec-labs.com`, which writes them to the shared Loki. The exporter is `@obsidion/ci-exporter`; `packages/tooling/ci-exporter/src/records.mjs` defines the fields.

A CI3 run builds and tests on EC2 build instances that GitHub does not report. Its `ci.job` record covers only the GitHub-hosted job that waits on them. The job's last step, `.github/ci3_instances.sh`, reads them from EC2 and writes one `ci3 instance` notice each. The exporter sends a `ci.instance` record per notice: the instance type, `spot` or `on-demand` lifecycle, `queue_s` from the job's start to the launch, `instance_s` from the launch to the termination, and `evicted` when spot reclaimed it. The `ci.run` record adds `instance_s`, `instance_count` and `spot_evictions`, and counts `instance_s` in `self_hosted_s`. A run that the `ci3.sh` success cache skips has no instance. A spot eviction is CI3's equivalent of `runner_lost`. Cost dashboards need a rate per instance type, not one hourly rate.

Each attempt sends one `ci.run` record, one `ci.job` record per job that got a runner, one `ci.instance` record per CI3 build instance, and one `ci.cache_usage` record. A `ci.job` record's `runner_lost` is true when GitHub reported that the job's runner lost communication mid-job, as after a Spot reclaim or a Gantry termination. `ci.run` and `ci.job` records of a PR run carry `pr_draft`, the PR's draft state when the export ran, so dashboards can show or hide draft runs. A record's body is JSON. Run and job records are timestamped at the attempt's completion, and the cache record when it was read. Query them with `{project="zkmoney", service_name="ci-exporter"} | json`. The labels follow the contract in `aztec-labs-eng/aztec-observability` (`docs/metric-labels.md`). Another repository reuses `service.name=ci-exporter` under its own `project`. Dashboards estimate cost from `self_hosted_s` and an hourly rate.

Loki keeps 30 days and answers at most one day per query, so dashboards plot day-by-day series.

## Setup

1. Get the shared ingestion key from the `aztec-observability` maintainers and store it as the repository secret `CI_OTEL_TOKEN`. Without it, the workflow warns and sends nothing.
2. Optional repository variables: `CI_OTEL_ENDPOINT` (default `https://otel.aztec-labs.com`) and `CI_OTEL_PROJECT` (default `zkmoney`).

## Re-sending

The exporter retries each failed request a few times. If the export still fails, re-send the attempt by running the workflow by hand with `run_id` and `run_attempt`. Set `dry_run` to print the records without sending them. All records share one Loki stream, and Loki refuses a record more than an hour older than the newest record in that stream. A re-send therefore works only for an attempt that completed less than an hour before the newest exported attempt.
