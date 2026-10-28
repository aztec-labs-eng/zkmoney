---
title: CI metrics in Grafana
---

# CI metrics in Grafana

The `CI — Metrics export` workflow (`.github/workflows/ci-metrics-export.yml`) runs after each completed attempt of the `CI` workflow. It reads that attempt from the GitHub API and sends OTLP log records to the shared Aztec collector `https://otel.aztec-labs.com`, which feeds the shared Grafana. The exporter is `@obsidion/ci-exporter` in `packages/tooling/ci-exporter`. It has no dependencies, so the workflow runs it with `node` and no install.

The records are logs, not metrics. Each export is a one-shot batch, and PR numbers, commits and authors are too many distinct values for metric labels. Grafana panels are LogQL metric queries over the records.

## Records

Each record's body is the record as JSON. Its timestamp is the completion time of the run or job. The attributes `ci.event`, `ci.workflow`, `ci.conclusion`, `ci.branch_class` and `ci.runner_class` repeat the body fields for indexing. The resource carries `project=zkmoney`, `service.name=ci-exporter`, `deployment.environment.name=ci` and `vcs.repository.name`. Loki indexes the first three as the labels `project`, `service_name` and `deployment_environment_name`, following the label contract in `aztec-labs-eng/aztec-observability` (`docs/metric-labels.md`). Another repository reuses `service.name=ci-exporter` with its own `project`.

`ci.run`, one per run attempt:

| Field | Meaning |
| --- | --- |
| `run_id`, `run_attempt` | The run and attempt. Together they identify the record. |
| `trigger` | GitHub event: `pull_request`, `push` or `workflow_dispatch`. |
| `branch_class` | `next`, `v6`, `main` or `alpha` for a push to that branch, `pr` when the run tested a PR, otherwise `other`. |
| `pr_number` | The PR the run tested. When GitHub leaves `pull_requests` empty, the exporter looks it up from the commit. |
| `conclusion`, `previous_conclusion` | This attempt's conclusion and, for a re-run, the previous attempt's. |
| `wall_s` | Attempt start to attempt end. |
| `runner_s`, `self_hosted_s` | Sum of this attempt's job durations, and the part on Gantry runners. |
| `job_count`, `reused_job_count` | Jobs with a runner, and jobs carried over from the previous attempt. |
| `cost_usd_est` | `self_hosted_s` × `CI_COST_PER_SELF_HOSTED_HOUR` / 3600. An estimate; GitHub-hosted time counts as 0. |

`ci.job`, one per job that got a runner (skipped jobs are left out):

| Field | Meaning |
| --- | --- |
| `job_id`, `job_name` | The job. `job_name` includes the reusable workflow prefix, for example `Sandbox Tests / FPC (claim)`. |
| `runner_class` | `gantry-ondemand`, `gantry`, `github-hosted` or `other`, from the job's labels. |
| `reused` | `true` when "re-run failed jobs" carried the job over from an earlier attempt. Its `duration_s` is 0 and its `queue_s` is null, so its time is counted once. |
| `queue_s`, `duration_s` | Queued to started, and started to completed. |
| `trigger`, `branch_class`, `pr_number` | Copied from the run record for filtering. |

`ci.cache_usage`, one per export: `actions_cache_bytes` and `actions_cache_count` of the repository's Actions cache, timestamped at export.

## Queries

The shared Loki lets one query span at most 24 hours (`max_query_length` in `aztec-observability`, `terraform/deploy-loki/values.yaml`). The 7-day and 30-day windows below need that limit raised. Until then, use `[24h]`.

| Measurement | LogQL |
| --- | --- |
| Failure rate on `next` | `sum(count_over_time({project="zkmoney", service_name="ci-exporter"} \| json \| event="ci.run" and branch_class="next" and conclusion="failure" [7d])) / sum(count_over_time({project="zkmoney", service_name="ci-exporter"} \| json \| event="ci.run" and branch_class="next" and conclusion=~"success\|failure" [7d]))` |
| Failure rate on PRs | the same with `branch_class="pr"` |
| Flake signal | `sum(count_over_time({project="zkmoney", service_name="ci-exporter"} \| json \| event="ci.run" and run_attempt > 1 and previous_conclusion="failure" and conclusion="success" [7d]))` |
| Wall clock p50, p90 | `quantile_over_time(0.9, {project="zkmoney", service_name="ci-exporter"} \| json \| event="ci.run" and branch_class="pr" and conclusion="success" \| unwrap wall_s [7d]) by ()` |
| Time to a failure verdict | the same with `conclusion="failure"` and `0.5` |
| Queue time by runner class | `quantile_over_time(0.9, {project="zkmoney", service_name="ci-exporter"} \| json \| event="ci.job" and reused="false" \| unwrap queue_s [7d]) by (runner_class)` |
| Runner hours by runner class | `sum by (runner_class) (sum_over_time({project="zkmoney", service_name="ci-exporter"} \| json \| event="ci.job" \| unwrap duration_s [7d])) / 3600` |
| Wasted runner time | `sum by (conclusion) (sum_over_time({project="zkmoney", service_name="ci-exporter"} \| json \| event="ci.run" and branch_class="pr" \| unwrap runner_s [7d]))` |
| Cost per PR | `topk(20, sum by (pr_number) (sum_over_time({project="zkmoney", service_name="ci-exporter"} \| json \| event="ci.run" and pr_number!="" \| unwrap cost_usd_est [30d])))` |
| Runs per PR | `sum by (pr_number) (count_over_time({project="zkmoney", service_name="ci-exporter"} \| json \| event="ci.run" and pr_number!="" [30d]))` |
| Time and failures per job | `quantile_over_time(0.9, {project="zkmoney", service_name="ci-exporter"} \| json \| event="ci.job" and reused="false" \| unwrap duration_s [7d]) by (job_name)` |
| Actions cache size | `max_over_time({project="zkmoney", service_name="ci-exporter"} \| json \| event="ci.cache_usage" \| unwrap actions_cache_bytes [1h]) by ()` |

The time `next` stays red needs the ordered `ci.run` records for `next`, not a single query. Build it as a Grafana table transformation.

Jobs are the smallest unit here. Package tasks run in one job, and the shared E2E stack runs several suites in one job, so per-suite and per-test numbers wait for the ci3 migration, whose test events carry them.

## Setup

1. Ask the `aztec-observability` maintainers for the shared ingestion key, and confirm that the authenticated logs route to Loki is deployed (`docs/loki.md` in that repository). oxide's collectors use the same endpoint and key.
2. Store it as the repository secret `CI_OTEL_TOKEN`. Without it, the workflow prints a warning and sends nothing.
3. Optional repository variables: `CI_OTEL_ENDPOINT` (default `https://otel.aztec-labs.com`), `CI_OTEL_PROJECT` (default `zkmoney`) and `CI_COST_PER_SELF_HOSTED_HOUR` (default `0.59`, from about $3,000 a month over 5,115 self-hosted hours in September and October 2026).

`workflow_run` runs the default branch's copy of the workflow, so the exporter starts after this file reaches `next`.

## Commissioning check

1. Run `CI — Metrics export` by hand with a recent `run_id`, `run_attempt` and `dry_run` set. Check the printed records.
2. Run it again without `dry_run`. Find the records in Grafana Explore with `{project="zkmoney", service_name="ci-exporter"} | json | run_id="<id>"` and check the stream labels the queries above assume.
3. Run it a third time with the same inputs. Check that the record count for that `run_id` does not change. The exporter sends identical lines with identical timestamps, which Loki drops as duplicates. If the count doubles, queries must deduplicate on `run_id`, `run_attempt` and `job_id` before the dashboard is trusted.
4. Check that records whose timestamp is several hours old are accepted, because a run's completion time comes before its export.

## Re-sending

A failed export does not retry on its own. Re-send one attempt with `workflow_dispatch`, passing `run_id` and `run_attempt`. Run locally with:

```shell
GITHUB_TOKEN=$(gh auth token) GITHUB_REPOSITORY=aztec-labs-eng/obsidion-wallet \
  node packages/tooling/ci-exporter/src/main.mjs --run-id <id> --attempt <n> --dry-run
```
