---
title: Error-report maintenance
---

# Error-report maintenance

zkmoney-api stores user-submitted error reports in the `error_reports` table. The wallet owns that table, its read contract and its maintenance. The cloud console only reads the `cloud_console_error_reports` view described in [the read contract](cloud-console-read-contract.md). It has no write access and runs no maintenance.

This runbook covers two manual operations in `packages/backend/zkmoney-api/src/maintenance/`:

- **purge** deletes expired reports in bounded batches.
- **classify** assigns a verified environment to legacy reports whose `report_environment` is NULL.

Nothing runs these operations on a schedule. An operator starts each run. Every command previews by default and changes rows only with `--execute`.

## Three separate time limits

| Limit | Value | Enforced by | Effect |
| --- | --- | --- | --- |
| Read visibility | `ERROR_REPORT_RETENTION_DAYS` (90 days) in `src/errorReportPolicy.ts` | The `cloud_console_error_reports` view, on every query | Older reports are hidden from readers whether or not a purge has run. |
| Physical deletion | `PURGE_AFTER_DAYS` in `src/maintenance/errorReports.ts`, set to `ERROR_REPORT_RETENTION_DAYS` | A manual `purge --execute` | Rows stay in `error_reports` until an operator purges them. A unit test fails if this threshold becomes shorter than the read window, because a purge would then delete reports the view still shows. |
| Backup retention | RDS automated backups and snapshots | Database infrastructure | Purged rows stay recoverable from backups until those expire. |

Source observation, not confirmed against the live accounts: `iac/modules/app-tier` keeps automated backups for `db_backup_retention_days`, which defaults to 7 days and is not overridden in `iac/zkmoney-app`. The module also takes a final snapshot when the database is destroyed. Manual snapshots are kept until someone deletes them. The backup owner below must confirm the live values.

## Owners and cadence

These values are not recorded yet. They are open operational acceptance items for the cloud-console rollout (ULT-1107 and ULT-1108). Do not execute a purge until they are recorded.

| Responsibility | Owner | Record |
| --- | --- | --- |
| Approves physical deletion per environment | Not recorded | Name and change record |
| Runs maintenance | Not recorded | Name |
| Purge cadence | Not recorded | For example monthly, plus after a large backlog |
| Backup retention and recovery | Not recorded | Confirmed automated-backup period, snapshot policy, and who restores |
| Legacy classification evidence | Not recorded | Who verifies provenance and the stopped-worker time |

## Safety checks

The CLI refuses to run, and changes nothing, in these cases:

- `--environment` is missing, or is not `staging` or `production`.
- `OBSIDION_TIER` is not set, or does not map to the selected environment. `dev` and `staging` map to `staging`; `prod` maps to `production`. The deployment sets the tier. The CLI never derives it from `--environment`. It checks the tier before it loads secrets or opens a database connection.
- The `cloud_console_policy` row is missing or names a different environment.
- For `classify`: `--execute` is given without `--evidence`, or a supplied evidence file is unreadable or does not match the exact scope (see [Legacy classification](#legacy-classification)).

Usage errors print a fixed message. A database failure that stops the command prints `error_report_maintenance_failed`, with `pgCode=<SQLSTATE>` when the error carries a valid SQLSTATE. A count that fails around `--execute` prints its own `outcome: "failed"` line instead; see [Interruption and retry](#interruption-and-retry). Output never includes SQL parameters, credentials or report text.

## Run in a deployed environment

The deployed image has no pnpm. Run the CLI as a one-off Fargate task on the service's current task definition, the same way `.github/scripts/db-migrate.sh` runs migrations. The task definition sets `OBSIDION_TIER` and `OBSIDION_SECRETS_SOURCE=aws`, and its task role reads `DATABASE_URL` from `/obsidion/<tier>/zkmoney-api/`.

The names below follow `iac/modules/app-tier`: cluster `obsidion-<tier>-cluster`, service `obsidion-<tier>-zkmoney-api`, container `zkmoney-api`, log group `/ecs/obsidion-<tier>-zkmoney-api`.

```sh
TIER=staging                       # staging or prod
ARGS="purge --environment staging" # production when TIER=prod; add --execute only after approval
CLUSTER="obsidion-$TIER-cluster"
SERVICE="obsidion-$TIER-zkmoney-api"

TASK_DEF=$(aws ecs describe-services --cluster "$CLUSTER" --services "$SERVICE" \
  --query 'services[0].taskDefinition' --output text)
NETWORK=$(aws ecs describe-services --cluster "$CLUSTER" --services "$SERVICE" \
  --query 'services[0].networkConfiguration' --output json)
echo "$NETWORK"                    # stop here if this prints null
OVERRIDES=$(jq -cn --arg args "$ARGS" '{containerOverrides: [{name: "zkmoney-api",
  command: ["sh", "-c", "exec node --import tsx src/maintenance/errorReportsCli.ts \($args)"]}]}')

TASK_ARN=$(aws ecs run-task --cluster "$CLUSTER" --task-definition "$TASK_DEF" \
  --launch-type FARGATE --network-configuration "$NETWORK" --overrides "$OVERRIDES" \
  --started-by report-maintenance --query 'tasks[0].taskArn' --output text)
aws ecs wait tasks-stopped --cluster "$CLUSTER" --tasks "$TASK_ARN"
aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$TASK_ARN" \
  --query 'tasks[0].{exitCode: containers[0].exitCode, stoppedReason: stoppedReason}'
```

If `NETWORK` is `null`, the service has no network configuration and the task cannot reach the database; do not start it. Use `FARGATE`, not the cluster's Spot capacity, so the task is not interrupted mid-run. `aws ecs wait tasks-stopped` gives up after 10 minutes. A purge run starts no new batch after 30 seconds, and each batch has a 5-second statement timeout. Only exit code `0` means the command completed. Any other value is a failed run. No exit code at all means the task stopped before the command ran; `stoppedReason` says why. With `--execute`, a failed count does not change the exit code: exit code `0` also covers a `busy` run that changed nothing and a run whose preview or remaining count failed, so always read the output. Read the output lines from the task's stream in `/ecs/obsidion-<tier>-zkmoney-api`. That log group keeps logs for 30 days by default, so copy the lines into the change record.

On a workstation with a local database, the same commands run as `pnpm --filter @obsidion/zkmoney-api reports:maintenance <args>` with `OBSIDION_TIER` and `DATABASE_URL` set.

## Purge

```sh
purge --environment staging            # preview
purge --environment staging --execute  # delete
```

The preview prints `{"action":"error_report_retention_preview","environment":…,"expired":"<count>"}`. The count includes every expired row: classified, NULL legacy rows, and rows for another environment.

With `--execute`, one run:

- takes a session advisory lock, so only one purge runs per database at a time. A second run reports `outcome: "busy"` and deletes nothing.
- deletes at most 10 batches of 500 rows, oldest first. It starts no new batch after 30 seconds. Each batch is one `DELETE` statement under the ingest pool's 5-second statement timeout. It filters and orders on `created_at`, which has an index.
- skips rows that other transactions have locked (`FOR UPDATE SKIP LOCKED`). A later run deletes them.
- prints `error_report_retention` with `outcome`, `rows`, `batches`, `durationMs` and `exhausted`, then `error_report_retention_remaining` with the `expired` count after the run.

`exhausted: true` means the run stopped at the batch or time limit before it found an empty batch. Rows may remain. It is not a count. Check `error_report_retention_remaining` and repeat bounded runs to clear a large backlog. Between runs, check ingest latency and errors.

Before the first purge in an environment, run the classification preview for the legacy range and record its counts. The purge deletes expired NULL rows as well. Classification does not protect a row from the purge.

## Legacy classification

Rows stored before migration `008_error_report_delivery.sql` added `report_environment` have NULL in that column. The read view never shows them. Classification assigns an environment only to NULL rows inside a time range and at or below a maximum ID that database and deployment records prove belong to that environment. Do not guess an environment. Do not use a default. Do not use the PostHog export backfill (`posthog:backfill-reports`) to classify rows. Rows whose origin is uncertain stay NULL and hidden.

Preview:

```sh
classify --environment staging --from 2026-08-01T00:00:00.000Z --to 2026-09-01T00:00:00.000Z --max-id 12345
```

`--from` is inclusive and `--to` is exclusive. Both must be UTC timestamps with milliseconds. `--max-id` is a positive integer no larger than the bigint maximum. The preview prints `eligible`, `firstId` and `lastId`.

Execution also needs `--execute --evidence <path>`. Passing `--evidence` without `--execute` checks the file against the scope during the preview and changes nothing. The evidence file is JSON with the same `environment`, `from`, `to` and `maxId` (as a string), plus:

- `verifiedBy`: the person who verified the provenance.
- `evidenceReferences`: non-empty list of change records or other references.
- `workersStoppedAt`: when the last error-report export worker stopped. It must not be in the future.

The CLI checks that the evidence matches the scope and that the database policy row names the same environment. It cannot check the deployment facts behind the evidence. The person in `verifiedBy` is responsible for them.

Classification must wait until every report export worker has stopped (ULT-1108). The export worker sends reports whose `report_environment` matches its tier and that are less than 90 days old and not yet delivered. If a worker is still running, it would export the rows that classification just labeled.

In a Fargate task, pass the evidence as an environment override and write it to a file inside the container. Set `ARGS` to the full `classify … --execute` arguments, build the overrides as below, then run the same `run-task` commands as above. Keep secrets and report text out of the evidence, because task overrides are visible to anyone who can describe the task. ECS limits all overrides of one task to 8192 characters, so keep `evidenceReferences` to short identifiers such as change-record IDs:

```sh
EVIDENCE=$(jq -c . evidence.json)
OVERRIDES=$(jq -cn --arg args "$ARGS" --arg evidence "$EVIDENCE" '{containerOverrides: [{name: "zkmoney-api",
  environment: [{name: "CLASSIFICATION_EVIDENCE", value: $evidence}],
  command: ["sh", "-c", "printf %s \"$CLASSIFICATION_EVIDENCE\" > /tmp/evidence.json && exec node --import tsx src/maintenance/errorReportsCli.ts \($args) --evidence /tmp/evidence.json"]}]}')
```

A classification run uses its own advisory lock and the same batch and time limits as the purge. It rereads the policy row before each batch. It updates only `report_environment` and leaves the forwarding columns unchanged. It skips rows that another transaction holds and never overwrites a row that is no longer NULL. It prints `error_report_classification` and `error_report_classification_remaining`.

## Verify a run

Record these items in the change record:

1. The preview line, before any `--execute`, or the preview failure when the count did not finish.
2. The approval for the purge, or the evidence file for classification.
3. The run event (`error_report_retention` or `error_report_classification`) and the `…_remaining` line.
4. For a purge, that the console still shows reports from the last 90 days, and that an expired report ID returns not found.

## Interruption and retry

Each batch is a separate statement and commits on its own. If a task stops, loses its connection or hits the statement timeout, the committed batches remain and the current batch is rolled back. Closing the connection releases the advisory lock. Running the same command again continues the work; the purge and classification predicates select only rows that still need the change.

- `outcome: "busy"`: another run holds the lock. Wait for it to finish, then run again.
- `outcome: "failed"` with `pgCode` on the run event: `rows` counts the batches committed before the failure. Fix the database condition, then run again. `57014` is a statement timeout.
- `outcome: "failed"` on a `…_preview` or `…_remaining` line: the count did not finish, for example `57014` when counting a large backlog takes longer than the statement timeout. The count is exact and has no batch limit. Without `--execute` the command fails. With `--execute` the bounded run still starts and its run event gives the committed rows. Repeat bounded runs; a later preview counts what remains.

## Effects on other database users

- **Ingest.** Report inserts continue during a run. New reports are never expired, so the purge does not touch them. Batches lock only the rows they change and skip rows locked elsewhere.
- **Report export worker (until ULT-1108 removes it).** It claims only reports newer than 90 days, but it commits the claim before it sends. A purge can delete a report that the worker claimed near the 90-day edge, and the worker can still send that report. `FOR UPDATE SKIP LOCKED` does not prevent this. Classification changes which rows it can export; see [Legacy classification](#legacy-classification).
- **Cloud console readers.** Expired reports are already hidden, so a purge does not change what readers see. Classification makes the classified rows visible if they are newer than 90 days.
- **Other tables.** Maintenance reads `cloud_console_policy` and changes only `error_reports`. It does not touch usage events, paylink events, or their views and exports.
- **Connections.** A run uses at most two connections from the zkmoney-api database user, next to the running service's pool. Include it in the database connection budget.

## Out of scope

- No scheduled or automatic deletion.
- No removal of the dormant `posthog_*` columns. The migration runner replays every SQL file on each deploy, so dropping columns needs a separate migration-ledger change first.
- No deletion of historical report events already sent to PostHog. That decision belongs to ULT-1108.
