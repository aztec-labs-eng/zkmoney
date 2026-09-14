# cloud-console operations

The cloud-console shows original retained error-report submissions from the web wallet and launch campaign. It serves one frontend and API from one HTTPS host. Google Workspace login grants verified `aztec-labs.com` members access to every enabled environment. The browser receives environment/source IDs and labels; database credentials and AWS roles stay on the server.

This runbook describes the implementation and required rollout evidence. It does not establish that infrastructure has been deployed, Google access configured, production provenance verified, old workers stopped, or historical PostHog events removed. Record those results in the rollout table before enabling live access or deploying the forwarding-removal layer.

## Staff access

Use the console URL recorded by the infrastructure owner. Sign in through Google. The API requires a verified email and an exact verified hosted-domain claim; an email suffix or login hint cannot grant access. The Workspace administrator configures app access and MFA. The console has no separate user-registration database.

The secure session lasts at most one hour and never beyond its Google ID-token expiry. Session expiry requires another sign-in. Logout clears the browser session. Removing a Workspace account can leave access for the remaining local session lifetime; immediate individual revocation requires another server mechanism.

Choose the environment in the header. A fresh visit chooses ready staging, otherwise the first ready environment in server order. Explicit URL selections remain selected even during an outage. Separate tabs can choose different environments. Environment changes clear records, totals, details and pagination; the Google session is shared. Check the environment label beside results and inside details before using a report ID.

Reports default to the last seven days in UTC. Filter by UTC range, platform, full version, context or report ID. Literal title/message search stays in POST bodies. Lists use 50 rows and Load more, with manual Refresh and last-fetched time. The initial cutoff stabilizes pagination but is not a transaction snapshot. Counts represent stored submissions, not distinct bugs, users or crash rates. Missing metadata is Unknown. Open a report for full original text; metadata disclosure contains report-stream identifiers that must not be joined to analytics.

The console includes no analytics or session replay. Report fields render as text. Do not paste raw diagnostics into logs, alerts or incident titles. A missing, deleted or expired detail uses the same not-found response.

## Infrastructure and reader access

Deploy the shared service once through [the central infrastructure root](../iac/cloud-console/README.md); [API configuration](../packages/backend/cloud-console-api/README.md) defines the exact SSM parameters and registry schema. Record its host, exact HTTPS Google callback, central hosting VPC, DNS/certificates, ECS task role and central SSM prefix. Keep CloudFront caching disabled and forward cookies and OAuth callback parameters. Enforce origin restrictions and allow task ingress only from the ALB. Verify authorization through the actual edge path.

For each environment, record the private database destination, certificate identity, security rules, return route, reader credential reference and verified report classification. The checked-in VPC defaults overlap at `10.0.0.0/16`; inspect deployed ranges before choosing routing. Where ranges overlap, use an approved private endpoint or address-translation design. Keep RDS private.

Run ingest migrations before provisioning the reader with `iac/scripts/cloud-console-reader.sh`. It requires verified provenance, a unique `cloud-console-error-report-reader-<database-id>` login and password per database, and the RDS CA bundle with certificate verification. It grants CONNECT, schema USAGE and SELECT on the report projection only. It revokes PUBLIC schema CREATE; assess existing schema users first. PostgreSQL roles are shared across a server, so each login receives direct database-local view grants without membership in a shared reader group. It does not grant table writes, ingest membership or paylink reporting access. Do not reuse `zkmoney_reporting` or an ingest password.

The view hides unclassified, wrong-environment and expired rows independently of API filters. No policy row means no visible reports. Verify actual reader credentials with SELECT and denied INSERT/UPDATE/DELETE/base-table/schema-create checks. Register staging first; enable production only after its independent routing, provenance and access checks pass.

Rotate one environment's reader secret at a time and verify the affected pool reconnects without interrupting the other environment. Test assumed-role credential refresh where used. Each task permits three connections per environment: six steady-state connections for staging plus production. Budget another three per simultaneously rotating pool while active reads drain, and allow for ECS rollout overlap. Include all replicas, ingestion, migrations and maintenance in the total connection budget. Database failure should mark only its environment/source unavailable; the API and identity service remain shared dependencies.

## Retention and legacy classification

The read view limits report visibility to 90 days on every query. The ingest service does not schedule report deletion. Physical cleanup requires an explicit maintenance CLI invocation. The backend owner must approve physical deletion and record backup retention before an operator executes a purge. An advisory lock prevents concurrent manual purge runs.

The purge also deletes unclassified legacy rows older than 90 days. Record legacy preview counts and provenance before executing a purge. Complete any evidence-backed classification and record its before/after counts first. Classification does not preserve expired rows: the purge deletes expired reports regardless of classification.

Each run deletes at most ten batches of 500 expired rows, with a 30-second budget for starting batches and the ingest pool's five-second statement timeout. Each batch is one short statement and skips rows locked by other work. Monitor remaining backlog and ingestion latency; repeat bounded runs for a large initial backlog. Expired rows remain stored until an operator deletes them; read expiry applies even if no purge runs.

Preview and manually execute a bounded purge from the ingest image using its maintenance credentials. The deployment or operator session must independently set `OBSIDION_TIER` to `dev`, `staging`, or `prod` before invoking the CLI. The command rejects a missing tier or a mismatch with `--environment` before loading secrets or connecting to PostgreSQL; it never derives the tier from the requested target:

```sh
pnpm reports:maintenance purge --environment staging
pnpm reports:maintenance purge --environment staging --execute
```

Legacy NULL-environment rows remain excluded. Do not infer their environment from a default or reuse the deleted PostHog export backfill. Preview only the time range and maximum ID supported by verified database/deployment provenance:

```sh
pnpm reports:maintenance classify --environment staging --from 2026-08-01T00:00:00.000Z --to 2026-09-01T00:00:00.000Z --max-id 12345
```

Execution additionally requires `--execute --evidence /secure/path/provenance.json`. The evidence file must contain the exact `environment`, `from`, `to` and string `maxId`, the agreed `verifiedBy` operator, nonempty `evidenceReferences`, and `workersStoppedAt`. Verify that all forwarding workers have stopped before recording that timestamp. The command validates matching evidence and database policy; it cannot independently attest to the deployment evidence. Keep ambiguous rows excluded.

Classification updates NULL rows only, in bounded batches. It is safe to rerun within the recorded scope and does not touch delivery state or export anything. Save preview counts, evidence, result counts and remaining counts in the change record. No physical forwarding-column cleanup is included: first introduce a migration ledger with verified baseline and fresh-install coverage, then remove only obsolete state.

Maintenance emits `error_report_retention` or `error_report_classification`, fixed outcome, rows, batches, duration and `exhausted`. A successful run with `exhausted: true` reached its batch or time budget before observing an empty batch; rows may remain, but this flag is not a remaining-row count. Alert on exhausted runs and inspect the backlog with the purge preview. Manual `purge --execute` also emits `error_report_retention_remaining` with an `expired` count after the run; track these counts to detect a growing backlog. Failures emit `maintenance_failed` and a validated PostgreSQL SQLSTATE in `pgCode` when available, without SQL parameters, credentials or raw report text. CLI usage errors print fixed validation messages; other CLI failures include `pgCode` when a validated SQLSTATE is available. Review the result of each requested invocation. Keep database slow-query/statement logging from recording search parameters or original report content.

## Cutover, PostHog history and recovery

1. Deploy the console with staging enabled. Record Google sign-in, unauthenticated rejection, reader grants, and submission → persistence → authenticated detail evidence.
2. Enable production only after equivalent independent checks. Exercise same-ID fixtures, switching during pending requests, separate tabs, one database outage, source recovery and credential rotation.
3. Deploy the ingest build with report forwarding removed only after that environment's read path passes readiness. Keep shared PostHog keys configured for ordinary events and delayed paylink exports.
4. Confirm every old worker-enabled ECS task has stopped. Record the final old task's exit time, a subsequent test submission and zero report captures, while ordinary analytics remain healthy. Already-sent events may appear in PostHog later.
5. Confirm expired direct details remain inaccessible without running a purge. If physical deletion is approved, preview and execute a bounded manual purge and record its result.

Use the exact report-specific seeded names and ownership markers documented in [analytics dashboards](analytics/dashboards.md). Before retiring any insights, inspect the full seeder `--prune --dry` result: it can select unrelated orphans and does not delete dashboards. Resolve exact project/insight/dashboard IDs and retire only the reviewed report items. Preserve usage and paylink dashboards.

The project owner must separately choose whether to retain historical `error_reported` events under existing retention or delete them, including downstream copies. Panel retirement and code removal do not delete events. If deletion is chosen, prepare a scoped procedure and counts for operator review before executing it. No historical deletion is authorized by this implementation.

Roll back the read service independently. Retain a known-good ingest image with forwarding removed as the ingest rollback. An older worker-enabled image may export dormant rows and is not the default rollback. Diagnose access using fixed authorization outcomes and source/query health; do not enable body logging. Measure first-page p95 and summary latency against representative retained volume alongside ingestion. Targets are below one second and three seconds respectively, not promises established by fixture tests.

## Ownership and rollout evidence

Agree named owners rather than assigning implementation staff implicitly. These deployment decisions remain pending until the relevant owner records them.

| Responsibility | Agreed owner | Required record |
| --- | --- | --- |
| Infrastructure | Pending | Console URL, central VPC/routes, per-environment destination/provenance, SSM/IAM, certificates and Google client/callback |
| Workspace access | Pending | Exact hosted domain, Internal consent where applicable, app access and MFA policy |
| Backend operations | Pending | Physical purge approval, backup retention, manual maintenance procedure, pool budget and monitoring |
| PostHog history | Pending | Exact retirement IDs, reviewed prune output and retain/delete decision covering downstream copies |

| Environment | Read readiness | Forwarding cutover | Maintenance and recovery |
| --- | --- | --- | --- |
| Staging | Pending: submission ID, persisted row, selected environment, authorized detail, freshness and denied access | Pending: removed-worker image, final old task exit, zero report captures and healthy other exports | Pending: purge run, expired detail rejection, outage/recovery and rotation |
| Production | Pending: same independent evidence after staging | Pending: same independent cutover evidence | Pending: same independent operations evidence |

Link completed evidence to ULT-922 and the relevant phase issue. Local tests use disposable databases and signed identity fixtures; they do not replace these records. Campaign fire-and-forget dispatch is not proof of persistence. Mobile currently opens a native share sheet and `/feedback` sends email only; neither is an API report source. AWS sources, combined feeds, live tailing, alerts on report content, bulk export and mobile API submission remain outside v1.
