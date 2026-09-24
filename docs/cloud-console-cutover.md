---
title: Error-report forwarding cutover
---

# Error-report forwarding cutover

This runbook removes the error-report PostHog export from each deployed `zkmoney-api` tier after the cloud-console can read that environment's reports. It also records the handover of report operations. It covers the wallet side only. The cloud-console repository documents console access, releases and console rollback.

Related wallet documents: [error reports](analytics/dashboards.md#error-reports-ult-827), the [read contract](cloud-console-read-contract.md), [report maintenance](cloud-console-maintenance.md) and the [cloud-console inventory](cloud-console-inventory.md).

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
- The forwarding-free commit has passed `pnpm --filter @obsidion/zkmoney-api test`, `pnpm --filter @obsidion/zkmoney-api test:pg`, `pnpm --filter @obsidion/web-wallet test:reports` and `pnpm --filter @obsidion/launch-campaign-web test:reports`. Those suites assert zero report exports and positive usage and paylink exports.
- [Report maintenance](cloud-console-maintenance.md) names the maintenance operator and the backup owner.
- The backend operations owner approves the cutover for this environment.

## Deploy and wait for the old tasks to stop

Set the tier once for the commands below:

```sh
TIER=staging   # or prod
CLUSTER="obsidion-$TIER-cluster"
SERVICE="obsidion-$TIER-zkmoney-api"
```

1. Record the starting state: the deployments and the running tasks with their task definitions and image digests.

   ```sh
   aws ecs describe-services --region eu-west-2 --cluster "$CLUSTER" --services "$SERVICE" \
     --query 'services[0].deployments[].{status:status,taskDefinition:taskDefinition,running:runningCount,rollout:rolloutState}'
   OLD_TASKS=$(aws ecs list-tasks --region eu-west-2 --cluster "$CLUSTER" --service-name "$SERVICE" \
     --desired-status RUNNING --query 'taskArns' --output text)
   aws ecs describe-tasks --region eu-west-2 --cluster "$CLUSTER" --tasks $OLD_TASKS \
     --query 'tasks[].{task:taskArn,taskDefinition:taskDefinitionArn,digest:containers[0].imageDigest}'
   ```

2. Deploy the forwarding-free build through the path in [Release order](#release-order).
3. Old tasks keep running, and keep exporting, until ECS replaces them. Wait until the service shows one `PRIMARY` deployment with rollout state `COMPLETED` and no task from the old task definition is running.
4. Record when each old task stopped. ECS lists stopped tasks for a limited time (at least one hour), so record them promptly.

   ```sh
   aws ecs describe-tasks --region eu-west-2 --cluster "$CLUSTER" --tasks $OLD_TASKS \
     --query 'tasks[].{task:taskArn,status:lastStatus,stoppedAt:stoppedAt}'
   ```

   The latest `stoppedAt` value is `workersStoppedAt` for this environment. Legacy classification in [report maintenance](cloud-console-maintenance.md) uses this value as evidence that the workers have stopped.

Any other process that runs an earlier build with this environment's capture key also runs the worker. This includes a local run configured with the staging key. Stop such processes before recording `workersStoppedAt`.

## Verify after the final old task stops

1. Submit one synthetic report through the real wallet or campaign Report action in this environment. Use synthetic diagnostics only. Record the submission time.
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
4. In the environment's PostHog project, allow for ingestion delay, then confirm that no `error_reported` event has a timestamp after `workersStoppedAt`. Exported events carry the original submission time. Events that old tasks sent before they stopped can arrive late, but their timestamps are earlier than `workersStoppedAt`.

   ```sql
   SELECT count() FROM events
   WHERE event = 'error_reported'
     AND timestamp > toDateTime('YYYY-MM-DD HH:MM:SS')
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
| Forwarding-free wallet commit, image digest and task definition revision | Pending | Pending |
| Last worker-enabled task definition revision and image digest | Pending | Pending |
| Old task ARNs and `workersStoppedAt` | Pending | Pending |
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

**Failed first deployment.** The first forwarding-free deployment in a tier has only worker-enabled predecessors. The ECS deployment circuit breaker rolls a failed deployment back to the previous revision, which starts the worker again. If that happens, record the time. To stop all PostHog exports until a forwarding-free revision runs, unset the tier's capture key and restart the service. This also stops usage, passkey result and paylink exports. Do not run a purge or a classification while a worker-enabled task runs: it can send a report that a purge deletes near the 90-day edge, and it exports rows that classification labels. Deploy a forwarding-free revision, record the new `workersStoppedAt`, then restore the key. Record the affected report range for the [history decision](#historical-report-events).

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

Each readiness row's `owners` name the console-deployment, infrastructure-state, network, database, reader-secrets, workspace, maintenance-backup and source-access-policy owners for that environment. The [inventory owner table](cloud-console-inventory.md#owners) tracks the same responsibilities. This runbook adds two roles:

| Responsibility | Owner | Record |
| --- | --- | --- |
| `zkmoney-api` deployment and wallet Terraform state | Pending | Deploy path, state location, known-good forwarding-free digests |
| PostHog projects | Pending | Retired object IDs and the historical event decision |

The handover is complete when both environments have a cutover record, the readiness owners and the two roles above are named, and the final record links:

- the cloud-console repository, release commit and image digest;
- the wallet commits for the read contract, report maintenance, the report tests and this cutover;
- the validation evidence for each commit and each environment.
