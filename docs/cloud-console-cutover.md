---
title: Error-report forwarding cutover
---

# Error-report forwarding cutover

This runbook removes the error-report PostHog export from each deployed `zkmoney-api` tier after the cloud-console can read that environment's reports. It also records the handover of report operations. It covers the wallet side only. The cloud-console repository documents console access, releases and console rollback.

Related wallet documents: [error reports](analytics/dashboards.md#error-reports-ult-827), the [read contract](cloud-console-read-contract.md) and [report maintenance](cloud-console-maintenance.md).

## What the cutover changes

The forwarding-free `zkmoney-api` build does not start the report export worker and has no report backfill command. Earlier builds start the worker in every task whose environment has a PostHog capture key. There is no separate switch, so deploying the new image to a tier is the change that stops report exports in that tier.

The cutover keeps these unchanged:

- `POST /v1/usage/error-reports`, its validation, consent behavior, metadata, `env` storage and `report_environment`;
- the `error_reports` table, all migrations and the dormant `posthog_*` columns;
- the PostHog capture keys, hosts, project IDs and peppers, which usage forwarding, the hourly passkey result export and the delayed paylink export use;
- the `error_reported` events already in PostHog, until the [history decision](#historical-report-events) is recorded.

Do not unset a capture key to stop report exports. That also stops usage, passkey result and paylink exports.

## Release order

Cut over staging and production separately. A ready staging environment does not release production.

- Staging backend deployments are manual. After the forwarding-free commit is on `next`, the next staging backend deployment cuts over staging. Use **CD — Backend APIs** (`deploy-backend.yml`) on `next` with `services: zkmoney-api`. A full staging **Deploy zkMoney** run also deploys it, so merge the commit only after staging is ready, or hold staging backend deployments until then.
- Production deploys every service from a `v` release tag of `next` through **Deploy Production Release**. The first production release that contains the forwarding-free commit is the production cutover. Do not create that release tag until the production prerequisites below are met.

## Prerequisites for each environment

- The environment's readiness row (ULT-1107) in the cloud-console repository, `docs/readiness/matrix.md`, has `decision: "ready"` and an explicit `w3Release` with `releasedAt` at or after `decidedAt` and a named `releasedBy`. A ready decision without `w3Release` does not release the cutover. Production also needs a ready staging row that was decided earlier.
- Copy these row fields into the cutover record: `decidedAt`, `w3Release`, `revisions.console.commit`, `revisions.console.imageDigest`, `revisions.provider.contractVersion`, `revisions.database.walletCommit`, `revisions.database.lastMigration` and `syntheticReport.reportId`. That report ID belongs to the readiness check; the cutover submits its own report after `workersStoppedAt`.
- The forwarding-free commit on `next` has passed `pnpm --filter @obsidion/zkmoney-api test`, `pnpm --filter @obsidion/zkmoney-api test:pg`, `pnpm --filter @obsidion/web-wallet test:reports` and `pnpm --filter @obsidion/launch-campaign-web test:reports`. Those suites assert zero report exports and positive usage and paylink exports. Record its full commit in the cutover record.
- [Report maintenance](cloud-console-maintenance.md) names the maintenance operator and the backup owner.
- The backend operations owner approves the cutover for this environment.

## Deploy and confirm that the workers have stopped

Set the tier once for the commands below. The task definition family has the same name as the service.

```sh
TIER=staging   # or prod
CLUSTER="obsidion-$TIER-cluster"
SERVICE="obsidion-$TIER-zkmoney-api"
```

1. Record the starting state: the deployments and the running tasks with their task definitions and image digests. This record names the last worker-enabled revision. It is not a complete list of worker tasks: ECS can start more tasks on a worker-enabled revision later, for example to replace a Spot or unhealthy task or to scale out.

   ```sh
   aws ecs describe-services --region eu-west-2 --cluster "$CLUSTER" --services "$SERVICE" \
     --query 'services[0].deployments[].{status:status,taskDefinition:taskDefinition,running:runningCount,rollout:rolloutState}'
   aws ecs list-tasks --region eu-west-2 --cluster "$CLUSTER" --family "$SERVICE" --query 'taskArns' --output text |
     xargs -r -n 100 aws ecs describe-tasks --region eu-west-2 --cluster "$CLUSTER" \
       --query 'tasks[].{task:taskArn,taskDefinition:taskDefinitionArn,digest:containers[0].imageDigest}' --tasks
   ```

2. Deploy the forwarding-free build through the path in [Release order](#release-order).
3. Wait until the service has exactly one deployment, with status `PRIMARY` and rollout state `COMPLETED`. Set `FORWARDING_FREE` to the forwarding-free commit in the cutover record and `COMMIT` to the full commit that this deployment built. Run the commands in a wallet checkout that has both commits. The `git merge-base` command must print `contains the forwarding-free change`. If it prints anything else, stop: the deployed build can still run the worker. The service's image must end in `:zkmoney-api-$COMMIT`. A circuit-breaker rollback also ends in `COMPLETED`, on the earlier revision. If the image differs, follow [Failed first deployment](#rollback-and-failures).

   ```sh
   FORWARDING_FREE=<forwarding-free commit from the cutover record>
   COMMIT=<full commit of the deployed build>
   git merge-base --is-ancestor "$FORWARDING_FREE" "$COMMIT" && echo "contains the forwarding-free change"
   aws ecs describe-services --region eu-west-2 --cluster "$CLUSTER" --services "$SERVICE" \
     --query 'services[0].deployments[].{status:status,taskDefinition:taskDefinition,rollout:rolloutState}'
   NEW_TASK_DEF=$(aws ecs describe-services --region eu-west-2 --cluster "$CLUSTER" --services "$SERVICE" \
     --query 'services[0].taskDefinition' --output text)
   aws ecs describe-task-definition --region eu-west-2 --task-definition "$NEW_TASK_DEF" \
     --query 'taskDefinition.containerDefinitions[0].image' --output text
   ```

4. Check that no task can still run the worker. The commands list every task of the family in the cluster, in both desired statuses, including one-off tasks and tasks that ECS is stopping. They print each task whose image is not the deployed build. A task with no image is printed too, because its build is unknown. A task keeps running, and exporting, until its status is `STOPPED`. While its connections drain, its desired status is already `STOPPED`.

   ```sh
   CHECK=$(mktemp)
   FAILED=0
   for DESIRED in RUNNING STOPPED; do
     ARNS=$(aws ecs list-tasks --region eu-west-2 --cluster "$CLUSTER" --family "$SERVICE" \
       --desired-status "$DESIRED" --query 'taskArns' --output text) || FAILED=1
     printf '%s\n' "$ARNS" | xargs -r -n 100 aws ecs describe-tasks --region eu-west-2 --cluster "$CLUSTER" \
       --output json --tasks >> "$CHECK" || FAILED=1
   done
   jq -s -c --arg tag ":zkmoney-api-$COMMIT" --argjson failed "$FAILED" '
     def deployed: (.containers[0].image // "") | endswith($tag);
     [.[].tasks[]] as $tasks | [.[].failures[]] as $failures | [$tasks[] | select(deployed | not)] as $other
     | ($other[] | {task: .taskArn, taskDefinition: .taskDefinitionArn, image: .containers[0].image,
                    status: .lastStatus, stoppedAt}),
       ($failures[] | {failure: .arn, reason}),
       {check: (if $failed == 0 and ($failures | length) == 0 and all($other[]; .lastStatus == "STOPPED")
                   and any($tasks[]; deployed and .lastStatus == "RUNNING") then "PASS" else "FAIL" end)}' "$CHECK"
   ```

   The last line is `{"check":"PASS"}` only when these conditions all hold:

   - every `list-tasks` and `describe-tasks` call succeeded;
   - ECS described every listed task, so no `failure` line is printed;
   - every printed task has status `STOPPED`;
   - at least one task of the deployed build is running. This catches a wrong cluster or family name, which lists no tasks.

   Any other result is a failed check, including an error message or a missing last line. Wait and run it again. Keep the output and the `$CHECK` file. ECS lists stopped tasks for a limited time and does not guarantee to list them, so the `stoppedAt` values do not show which worker stopped last.

5. Right after a passing check, read `workersStoppedAt` from the environment's database clock, rounded up to the next second:

   ```sql
   SELECT to_char(date_trunc('second', clock_timestamp() AT TIME ZONE 'UTC') + interval '1 second',
                  'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS workers_stopped_at;
   ```

   When the check passes, every task that could run the worker has stopped. This includes tasks that step 1 did not record and stopped tasks that ECS no longer lists. The value is read after the check, so no worker ran after it. Rounding up keeps that true when the value is written without fractions of a second. The service then has only the forwarding-free deployment, so ECS starts no worker-enabled task by itself. The value can be later than the last stop. The checks below and legacy classification only need a time after which no worker ran, so a later value is safe. The database clock also sets report `created_at` and the timestamp of exported events, which those checks compare with this value. Legacy classification in [report maintenance](cloud-console-maintenance.md) uses this value as evidence that the workers have stopped.

Any other process that runs an earlier build with this environment's capture key also runs the worker. This includes a local run configured with the staging key. Stop such processes before the check.

`workersStoppedAt` holds only while no worker-enabled task runs. A rollback to a worker-enabled revision, a one-off task on one, or a Terraform plan made before the deployment and applied after it can start the worker again. If that happens, return the service to a forwarding-free revision and stop any other worker-enabled task. Then repeat steps 3 to 5, record the new value and the reason, and repeat the verification below. Record the affected report range for the [history decision](#historical-report-events).

## Verify after `workersStoppedAt`

1. After `workersStoppedAt`, submit one synthetic report through the real wallet or campaign Report action in this environment. Use synthetic diagnostics only. Record the submission time.
2. Confirm that the row exists with the expected metadata and `report_environment`, and that no report created after `workersStoppedAt` has export activity. Use an operator database session that can read `error_reports`; the console reader cannot see the delivery columns. Set `workers_stopped_at` to the recorded value in psql.

   ```sql
   SELECT count(*) AS reports,
          count(*) FILTER (WHERE posthog_attempts > 0 OR posthog_payload IS NOT NULL
                             OR posthog_delivered_at IS NOT NULL) AS export_activity
   FROM error_reports
   WHERE created_at > :'workers_stopped_at'::timestamptz;
   ```

   Expected: `reports` is at least 1 and `export_activity` is 0.

3. Open the report in the cloud-console under the readiness row's `consoleEnvironmentId`, whose `registryEntry.reportEnvironment` must equal this environment, and record the detail result. Confirm that the other environment does not show it.
4. In the environment's PostHog project, allow for ingestion delay, then confirm that no `error_reported` event has a timestamp after `workersStoppedAt`. Exported events carry the report's `created_at`. Events that old tasks sent before they stopped can arrive late, but their timestamps are earlier than `workersStoppedAt`. Write `workersStoppedAt` into the literal with a space in place of the `T` and without the final `Z`: `2026-09-26T08:01:03Z` becomes `toDateTime('2026-09-26 08:01:03', 'UTC')`. Keep the `'UTC'` argument: without it, PostHog reads the literal in the project's time zone.

   ```sql
   SELECT count() FROM events
   WHERE event = 'error_reported'
     AND timestamp > toDateTime('YYYY-MM-DD HH:MM:SS', 'UTC')
   ```

5. Confirm that the remaining analytics still arrive. New wallet usage events appear in the project after the cutover time. The hourly paylink export advances `posthog_paylink_cursor.last_forwarded_id` after its next run when eligible rows exist.
6. Record the forwarding-free image digest and task definition revision as the known-good ingest rollback for this environment.

## Per-environment cutover record

| Field | Staging | Production |
| --- | --- | --- |
| Readiness row: link, `decidedAt`, `w3Release.releasedAt` and `releasedBy` | Pending | Pending |
| `revisions.console.commit`, `revisions.console.imageDigest`, `revisions.provider.contractVersion` | Pending | Pending |
| `revisions.database`: wallet commit and last migration | Pending | Pending |
| Readiness report ID (`syntheticReport.reportId`) | Pending | Pending |
| Forwarding-free commit, deployed build commit, image digest and task definition revision | Pending | Pending |
| Last worker-enabled task definition revision and image digest | Pending | Pending |
| Worker check output and `workersStoppedAt`, with any replaced value and the reason | Pending | Pending |
| Cutover report: submission time, row ID, persistence check | Pending | Pending |
| Console detail result in the selected environment | Pending | Pending |
| Report export activity after `workersStoppedAt` (database and PostHog) | Pending | Pending |
| Usage and paylink exports after cutover | Pending | Pending |
| Known-good forwarding-free rollback digest | Pending | Pending |
| Operator and date | Pending | Pending |

Record evidence links, not raw report contents, credentials or tokens.

## Rollback and failures

**Ingest regression after the cutover.** Point the service at the recorded forwarding-free task definition revision:

```sh
aws ecs update-service --region eu-west-2 --cluster "$CLUSTER" --service "$SERVICE" \
  --task-definition "obsidion-$TIER-zkmoney-api:<forwarding-free-revision>"
```

Do not roll back to a worker-enabled revision. A worker-enabled task claims every undelivered report for its environment from the last 90 days, including reports submitted after the cutover, and exports them.

**Failed first deployment.** The first forwarding-free deployment in a tier has only worker-enabled predecessors. The ECS deployment circuit breaker rolls a failed deployment back to the previous revision, so worker-enabled tasks keep running or start again. If that happens, record the time. To stop all PostHog exports until a forwarding-free revision runs, unset the tier's capture key and restart the service. This also stops usage, passkey result and paylink exports. Do not run a purge or a classification while a worker-enabled task runs: it can send a report that a purge deletes near the 90-day edge, and it exports rows that classification labels. Deploy a forwarding-free revision, record `workersStoppedAt` with steps 3 to 5 of [Deploy and confirm that the workers have stopped](#deploy-and-confirm-that-the-workers-have-stopped), then restore the key. Record the affected report range for the [history decision](#historical-report-events).

**Console regression.** Roll back the console from its own repository. Console rollback does not change ingest.

**One environment's database or reader is unavailable.** The console shows that environment as unavailable. Repair its route, credentials or reader pool. Do not restore report exports to compensate.

## Retire the PostHog report objects

Deployments that ran the export worker seeded these objects in each project. The seeder does not define them, so re-running it does not recreate them.

| Object type | Exact name |
| --- | --- |
| Dashboard | Error reports |
| Insight | Latest error reports |
| Insight | Error reports per day |
| Insight | Common reported error categories |
| Insight on the **Passkeys** dashboard | Error reports by provider and browser |

Retire them in each project after that environment's cutover:

1. Run the seeder dry run with operator credentials and save the complete output:

   ```sh
   cd packages/backend/zkmoney-api
   pnpm posthog:seed --env staging --dry --prune
   pnpm posthog:seed --env production --dry --prune
   ```

   The dry run lists every seeded insight that the specification no longer defines. It can include unrelated insights. It never lists dashboards, because the seeder does not delete dashboards.

2. For each object in the table, record the project ID, object ID, URL and `seeded` tag.
3. Delete exactly those objects by ID in PostHog. Keep the Passkeys dashboard and its other insights. Do not run a mutating `--prune`: it deletes every seeded insight that the specification no longer defines, not only these four insights.
4. Confirm that the usage, Passkeys and paylink dashboards and their remaining insights are unchanged.

Retiring these objects does not delete historical events.

## Historical report events

The PostHog project owner decides, for each project, whether to keep historical `error_reported` events under the project's retention or delete them. The decision also covers downstream copies such as exports and warehouse destinations. Stopping exports and retiring panels delete nothing. This runbook does not authorize deletion. If deletion is chosen, prepare a scoped procedure with event counts for operator review before running it.

| Field | Staging | Production |
| --- | --- | --- |
| Owner | Pending | Pending |
| Decision (retain or delete) and date | Pending | Pending |
| Event count and time range | Pending | Pending |
| Downstream copies and their disposition | Pending | Pending |

## Ownership and handover

Each readiness row's `owners` name the console-deployment, infrastructure-state, network, database, reader-secrets, workspace, maintenance-backup and source-access-policy owners for that environment. This runbook adds two roles:

| Responsibility | Owner | Record |
| --- | --- | --- |
| `zkmoney-api` deployment and wallet Terraform state | Pending | Deploy path, state location, known-good forwarding-free digests |
| PostHog projects | Pending | Retired object IDs and the historical event decision |

The handover is complete when both environments have a cutover record, the readiness owners and the two roles above are named, and the final record links:

- the cloud-console repository, release commit and image digest;
- the wallet commits for the read contract, report maintenance, the report tests and this cutover;
- the validation evidence for each commit and each environment.
