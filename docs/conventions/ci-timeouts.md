---
title: CI job timeouts
---

# CI job timeouts

Every job in a `ci*.yml` workflow that runs on a runner sets `timeout-minutes`. A slow test addition then fails its own PR, not every later run. `.github/scripts/job-timeouts.test.mjs` fails the repository invariants when a job has no timeout. A reusable-workflow caller cannot take `timeout-minutes`, so the called workflow sets one on each of its jobs.

## Budget

A job's budget is `ceil5(1.5 × p90 + 3)` minutes, from its successful runs over the last 30 days. It is never below the slowest observed successful run plus one minute. An existing budget that is already tighter stays. A job whose last step must fail before the job does also reserves its setup time: the v5-frozen migration job takes 45 minutes, not the formula's 35. The 2026-10-29 budgets come from 30 days of runs to 2026-10-27 and a sample of 1,315 successful runs.

A step inside a job that must fail before the job does sits inside the job budget: the shared E2E step, the harness run deadline (`packages/e2e-harness/src/run/config.ts`) and the FPC deadline in `ci-sandbox.yml`. Each leaves time for the log upload and cleanup steps after it.

## Raise a timeout

Add the `ci-raise-timeout` label to the PR, then push or re-run all jobs. The label doubles each job budget and the deadlines inside it. Sandbox cleanup time stays the same. Jobs that test nothing keep fixed budgets: `plan`, `gate`, the E2E suite map, the ci-draft toggle, the Oxide pin check, and the preview guard, warm-up and publish jobs.

- `ci.yml` reads the PR's labels live in `plan` and passes `raise_timeout` to each reusable workflow.
- `ci-draft` dispatches carry no labels. `ci-draft.yml` sends `raise_timeout: true` when the PR has the label. A branch whose workflows predate the input rejects it, so the dispatcher retries without it and warns.
- A push or merge-queue run has no label. To raise its timeouts, dispatch the workflow with `raise_timeout`: `gh workflow run ci.yml --ref <branch> -f raise_timeout=true`.
- The path-filtered PR workflows read the label from the event, so push after you add it.

The label makes a slower suite a visible choice in review. When a suite needs the raised budget for good, raise its budget in the workflow instead.
