# cloud-console-api

The console reads original error reports through `cloud_console_error_reports`. The ingest service
owns its migrations. The view joins an administrator-provisioned environment policy and hides rows
older than 90 days, including direct detail reads. An unprovisioned database returns no records.
NULL and other-environment rows remain excluded.

Run ingest migrations, then `iac/scripts/cloud-console-reader.sh` as the database administrator with
verified environment provenance and a separate reader password for each database. The script
requires certificate-verified TLS and an RDS CA bundle. Store the resulting credential in the
environment's restricted SSM path. It revokes PUBLIC schema CREATE; check any existing users that
relied on that privilege before running it. Keep the paylink reporting role separate. Do not grant
the reader ingest membership, table access or ownership.

`SourceAdapter` defines descriptors and `list/get/summarize` operations. The core DTOs contain no
SQL or database credentials. Source-native identifiers and PostgreSQL timestamps retain their string
representation and microseconds. Cursors are authenticated, bounded, and bind the environment,
source, normalized filters, initial cutoff and final row tuple. An initial cutoff is not a
transaction snapshot: concurrent commits with earlier timestamps and retention/deletion can change
totals.

Queries default to seven days and 50 rows. The maximum page is 100 rows, the maximum range is 90
days, and literal title/message search requires three characters. Search terms must be sent in POST
bodies. Query values are parameterized; SQL wildcards are escaped. Missing metadata remains NULL.
Summaries count submissions, including repeated submissions, and return at most 20 contexts.

The initial index is `(report_environment, created_at DESC, id DESC)`. Budget three connections per
environment per task and a three-second statement timeout. Two environments therefore permit six
connections per task; multiply by the replica count and include ingest/maintenance connections.
First-page p95 below one second and summaries below three seconds are measurement targets. Small
test fixtures establish correctness, not deployed performance. Capture `EXPLAIN (ANALYZE, BUFFERS)`
and latency against representative retained volume alongside ingestion before adding indexes or
enabling production.

Run `pnpm build`, `pnpm test` and `pnpm test:pg` in this package. The Postgres suite requires
Docker, uses port 5438 and owns the `cloud-console-test-db` container. It creates two disposable
databases, tests actual login grants, and replays migrations on clean and populated databases. Set
`CLOUD_CONSOLE_PLAN_PATH` to retain its sample query plan. Run other shared-database report suites
sequentially.

The provisioner disables statement, duration and parameter logging for reader logins. Verify deployed parameter-group, audit-extension and ingress logging separately; those can impose additional logging outside this process.
