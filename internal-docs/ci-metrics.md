---
title: CI metrics in Grafana
---

# CI metrics in Grafana

After each completed attempt of the `CI3` workflow, `.github/workflows/ci-metrics-export.yml` reads that attempt from the GitHub API and sends OTLP log records to the shared collector `https://otel.aztec-labs.com`, which writes them to the shared Loki. The exporter is `@obsidion/ci-exporter`; `packages/tooling/ci-exporter/src/records.mjs` defines the fields.

Each attempt sends one `ci.run` record, one `ci.job` record per job that got a runner, and one `ci.cache_usage` record. A `ci.job` record's `runner_lost` is true when GitHub reported that the job's runner lost communication mid-job, as after a Spot reclaim or a Gantry termination. `ci.run` and `ci.job` records of a PR run carry `pr_draft`, the PR's draft state when the export ran, so dashboards can show or hide draft runs. A record's body is JSON. Run and job records are timestamped at the attempt's completion, and the cache record when it was read. Query them with `{project="zkmoney", service_name="ci-exporter"} | json`. The labels follow the contract in `aztec-labs-eng/aztec-observability` (`docs/metric-labels.md`). Another repository reuses `service.name=ci-exporter` under its own `project`. `self_hosted_s` is 0 for a CI3 run, because GitHub does not report CI3's EC2 build instances.

CI3 reports those instances itself. `bootstrap_ec2` sends one `ci.instance` record per instance straight to the collector, under `service.name=ci3`: `run_id` and `run_attempt`, the instance type, `spot` or `ondemand` lifecycle, `instance_s` from the request to the end of the run, `ready_s` from the request until the instance accepts commands, and `evicted`. Query them with `{project="zkmoney", service_name="ci3"} | json`. Dashboards estimate cost from `instance_s` and an hourly rate, and get the result of an instance's run from the `ci.run` record with the same `run_id` and `run_attempt`. Each test that runs sends one `ci.test` record from `run_test_cmd` in the build container: `run_id`, `run_attempt`, `pr_number`, `test_cmd`, `passed`, `failed` or `flaked` `status`, `duration_s` of its last attempt, and `log_id`, its log at `ci.aztec-labs.com/<log_id>`. `ci.sh` gives the container the `CI3_EVENT_*` settings for it through `CI3_PASS_ENV`. A test that the cache skips sends no record. A failed send loses that record, because nothing resends it.

Loki keeps 30 days and answers at most one day per query, so dashboards plot day-by-day series.

## Setup

1. Get the shared ingestion key from the `aztec-observability` maintainers and store it as the repository secret `CI_OTEL_TOKEN`. Without it, the workflow warns and sends nothing.
2. Optional repository variables: `CI_OTEL_ENDPOINT` (default `https://otel.aztec-labs.com`) and `CI_OTEL_PROJECT` (default `zkmoney`).

## Re-sending

The exporter retries each failed request a few times. If the export still fails, re-send the attempt by running the workflow by hand with `run_id` and `run_attempt`. Set `dry_run` to print the records without sending them. All records share one Loki stream, and Loki refuses a record more than an hour older than the newest record in that stream. A re-send therefore works only for an attempt that completed less than an hour before the newest exported attempt.
