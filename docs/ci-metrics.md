---
title: CI metrics in Grafana
---

# CI metrics in Grafana

After each completed attempt of the `CI` workflow, `.github/workflows/ci-metrics-export.yml` reads that attempt from the GitHub API and sends OTLP log records to the shared collector `https://otel.aztec-labs.com`, which writes them to the shared Loki. The exporter is `@obsidion/ci-exporter`; `packages/tooling/ci-exporter/src/records.mjs` defines the fields.

Each attempt sends one `ci.run` record, one `ci.job` record per job that got a runner, and one `ci.cache_usage` record. A record's body is JSON. Every record of an attempt has the run's completion time as its timestamp, so it stays inside Loki's out-of-order window of about one hour. Query them with `{project="zkmoney", service_name="ci-exporter"} | json`. The labels follow the contract in `aztec-labs-eng/aztec-observability` (`docs/metric-labels.md`). Another repository reuses `service.name=ci-exporter` under its own `project`. Dashboards estimate cost from `self_hosted_s` and an hourly rate.

Loki keeps 30 days and answers at most one day per query, so dashboards plot day-by-day series.

## Setup

1. Get the shared ingestion key from the `aztec-observability` maintainers and store it as the repository secret `CI_OTEL_TOKEN`. Without it, the workflow warns and sends nothing.
2. Optional repository variables: `CI_OTEL_ENDPOINT` (default `https://otel.aztec-labs.com`) and `CI_OTEL_PROJECT` (default `zkmoney`).

## Re-sending

The exporter retries each failed request a few times. If the export still fails, re-send the attempt by running the workflow by hand with `run_id` and `run_attempt`. Loki accepts a re-send only within about an hour of the stream's newest record, and drops a record it already has. Set `dry_run` to print the records without sending them.
