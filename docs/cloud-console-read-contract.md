---
title: Cloud-console error-report read contract
---

# Cloud-console error-report read contract

> **Deprecated.** The cloud console is no longer used, and no tier has a console reader.

zkmoney-api owns the `error_reports` table. A console reads reports only through the `cloud_console_error_reports` view, with a separate restricted login for each database. This document describes version 1 of that read contract. The machine-readable form, [`packages/backend/zkmoney-api/src/db/cloud-console-read-contract.v1.json`](../packages/backend/zkmoney-api/src/db/cloud-console-read-contract.v1.json), lists the view's columns, the index, and the reader's attributes, privileges and settings; the provider tests compare a real database with it. The version number is `CLOUD_CONSOLE_READ_CONTRACT_VERSION` in [`src/errorReportPolicy.ts`](../packages/backend/zkmoney-api/src/errorReportPolicy.ts). The contract does not change report ingestion or report forwarding.

## Projection

The view has the 11 columns in the contract file, in that order, and is defined `WITH (security_barrier = true)`. It excludes the forwarding columns (`posthog_*`), the reporting device description `env`, and any column that a later migration adds to `error_reports`. A new column is visible to consumers only after a contract change.

- `id` is a `bigint` that can exceed the JavaScript safe-integer range. Read it as a decimal string.
- `created_at` has microsecond precision, which a JavaScript `Date` loses. Read it as text.
- PostgreSQL reports every view column as nullable. The contract file's `nullable` describes the values: `report_environment` is nullable in `error_reports`, but the view's join with the policy row removes NULL values.

`error_reports_environment_created_id_idx` indexes `error_reports (report_environment, created_at DESC, id DESC)` for newest-first pages within one environment.

## Visibility policy

- `cloud_console_policy` holds at most one row. The row names the environment that an operator verified for the database: `staging` or `production`. If the row is missing, the view returns no rows.
- A report is visible only when its `report_environment` equals the policy environment. Unclassified legacy rows (NULL) and rows of the other environment are not visible.
- A report is visible only while `created_at >= statement_timestamp() - INTERVAL '90 days'`.
- These rules apply to every query on the view: lists, aggregates, and reads of one report by ID.

The 90-day window controls read visibility only. Expired rows stay in `error_reports` until an operator deletes them. `ERROR_REPORT_RETENTION_DAYS` in `src/errorReportPolicy.ts` has the same value, and `test/db/cloudConsoleReadContract.test.ts` fails if the constant, the contract file and the view differ.

## Reader login

Each database gets its own login named `cloud-console-error-report-reader-<database-id>`, where `<database-id>` uses `a-z`, `0-9` and `-`. PostgreSQL limits role names to 63 bytes and the provisioner rejects longer names, so `<database-id>` is 1–29 characters. The login is separate from the `zkmoney_api` ingest role and the `zkmoney_reporting` paylink reporting role.

The reader holds exactly these privileges:

- `CONNECT` on its database.
- `USAGE` on schema `public`.
- `SELECT` on `cloud_console_error_reports`, without grant option.

It has no other relation, column, sequence, or schema privilege, no `CREATE` or `TEMP` on the database, no `EXECUTE` on non-system routines, and no role memberships. Its attributes are `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`. Its password does not expire (`VALID UNTIL 'infinity'`). The provisioner keeps an existing positive `CONNECTION LIMIT` and refuses `CONNECTION LIMIT 0`, which blocks every login.

The reader's settings are listed in the contract file under `reader.settings`. Sessions start read-only, each statement times out after 3 seconds, and the server does not log the reader's statement text or parameters, including for slow or failed statements, so report text and search terms from its queries are not written to the database log. These are the reader's only settings in its database. A setting made with `ALTER ROLE ... IN DATABASE` takes precedence over a role-wide setting, so the provisioner removes every other role-wide setting of the reader and every setting of the reader in its database. It does not change the reader's settings in other databases.

The provisioner sets the role comment to `cloud-console:<host>:<database>:<environment>`. It refuses to use an existing role whose comment differs from that value.

## Database-wide effects of provisioning

[`iac/scripts/cloud-console-reader.sh`](../iac/scripts/cloud-console-reader.sh) makes two changes that affect every login in the database:

- `REVOKE CREATE ON SCHEMA public FROM PUBLIC`. PostgreSQL 15 and later already use this default in new databases. `iac/scripts/rds-bootstrap.sh` grants the service role `ALL ON SCHEMA public` directly, so `zkmoney_api` can still run migrations.
- `REVOKE TEMP ON DATABASE <database> FROM PUBLIC`. A login without its own `TEMP` grant can no longer create temporary tables in that database. zkmoney-api does not use temporary tables. Before provisioning, list the database's logins and grant `TEMP` directly to any login that needs it, for example an analyst login that is a member of `zkmoney_reporting`.

The provisioner does not revoke `CONNECT` or schema `USAGE` from PUBLIC. A reader can connect to another database on the same server, but it has no privilege on that database's view.

The provisioner's privilege check includes grants made to PUBLIC. A later migration, extension, or grant can expose a new object through PUBLIC, so run the provisioner again after such a change. It fails and names the object if the reader can reach more than the view.

## Migration prerequisites

- PostgreSQL 15 or later. The provisioner uses `has_parameter_privilege` and relies on `GRANT SET ON PARAMETER`. The RDS parameter group family is `postgres16`.
- Required migrations: `002_error_reports.sql`, `008_error_report_delivery.sql` (adds `report_environment`), `011_cloud_console_read_model.sql`, `011a_cloud_console_index.sql` and `011b_cloud_console_index_check.sql`. The runner [`src/db/migrate.ts`](../packages/backend/zkmoney-api/src/db/migrate.ts) applies every file in lexical order on each deploy.
- The runner sends each file as one query on one session, with no surrounding transaction. PostgreSQL runs a multi-statement query as one transaction, and `CREATE INDEX CONCURRENTLY` cannot run inside a transaction. Keep `011a` a single statement. Do not concatenate migration files or wrap them in a transaction.
- An interrupted concurrent build leaves an invalid index. `IF NOT EXISTS` in `011a` then skips it, as it skips an index of the same name with another definition. `011b` compares the index's `pg_get_indexdef` with the definition above and stops the runner with `cloud-console index is invalid or differs from its definition`. To recover, stop the migration process, run `DROP INDEX CONCURRENTLY public.error_reports_environment_created_id_idx` outside a transaction as the index owner, and run the migrations again.
- `011` grants `pg_database_owner` `SELECT WITH GRANT OPTION` on the view and `SELECT, INSERT, UPDATE` on `cloud_console_policy`. This lets the database owner provision readers without superuser.

## Provisioning a reader

Run the provisioner after the migrations, once per database, as a database administrator. The administrator needs `CREATEROLE`, ownership of the database, and `SET` privilege on the superuser-context logging parameters in the reader's settings (`GRANT SET ON PARAMETER ... TO <administrator>`, run by a superuser). The script reads `VERIFIED_REPORT_ENVIRONMENT`, `PGHOST`, `PGDATABASE`, `PGUSER`, `PGSSLROOTCERT`, `CLOUD_CONSOLE_READER_ROLE` and `CLOUD_CONSOLE_READER_PASSWORD`, and connects with `sslmode=verify-full`. Set `VERIFIED_REPORT_ENVIRONMENT` only after verifying the database's origin; the script does not infer it.

The script runs one transaction. It refuses to:

- change an existing classification;
- use an existing role reserved for another database or environment;
- use a role with `SUPERUSER`, `REPLICATION` or `BYPASSRLS`, memberships, or owned objects;
- use a role with `CONNECTION LIMIT 0`;
- continue when the administrator cannot set the logging settings;
- continue when the reader has a setting the administrator may not reset. `RESET ALL` skips such a parameter; a superuser must reset it.

It commits only if the final privilege check passes. It removes a view grant option that the administrator granted. A grant option granted by the view owner must be revoked by that owner before the script is run again. Reclassifying a database is a separate manual operation.

On RDS, `iac/scripts/rds-bootstrap.sh` creates the database as the master user, so the master user owns it. The master user has `rds_superuser`, not superuser, and whether it can set the logging parameters on RDS PostgreSQL 16 has not been verified. The first provisioner run as the master user in each environment checks it: if the privilege is missing, the script stops with `Administrator cannot set reader logging defaults` and changes nothing.

Running the provisioner against staging or production, storing the reader credential, and opening the network path are operational steps outside this contract.

### Exit status

- `0`: the transaction committed.
- `3`: the script refused an input before it started `psql`, so nothing reached the server.
- `4`: `psql` failed, and the outcome is unknown. A statement that PostgreSQL rejected also gives `4`; `psql` prints the error. `psql`'s own exit status cannot show whether `COMMIT` ran: the connection can drop during `COMMIT`, and an interrupted `psql` exits non-zero even after `COMMIT`.
- Any other status, such as a signal's, also leaves the outcome unknown.

### Reader password handling

The script never sends the reader password to PostgreSQL. It derives a SCRAM-SHA-256 verifier from `CLOUD_CONSOLE_READER_PASSWORD`, with a new random salt, and sends `ALTER ROLE ... PASSWORD '<verifier>'`, so the password is not in SQL text, server logs or process arguments. It generates all SQL before it starts `psql` and turns off shell tracing.

The password must be valid UTF-8; the script refuses anything else before it starts `psql`. Generate reader passwords from ASCII characters: clients prepare non-ASCII passwords differently, and node-postgres, which this repository uses, does not apply every rule PostgreSQL applies, so a non-ASCII password can fail to log in from some clients.

The verifier is still sensitive. With a leaked verifier, an attacker can test password guesses offline, and with a leaked verifier and a captured login exchange, an attacker can log in as the reader ([RFC 5802, section 9](https://www.rfc-editor.org/rfc/rfc5802#section-9)). The administrator session can record the `ALTER ROLE` statement, and so the verifier: in the server log when `log_statement` includes it, when it runs longer than `log_min_duration_statement` (500 ms in the RDS parameter group), when the statement fails, and in extensions or monitoring that capture SQL text. The script does not change the administrator session's logging settings. Use a long random password so that offline guessing is not practical, and rotate the password if a verifier is exposed.

## Changing the contract

Review any change to the view, the policy table, the index, the provisioner, or the contract file together with the provider tests.

- Compatible changes keep version 1: a new index, or a new nullable column appended to the view. Update the contract file and this document in the same change. Consumers must select columns by name, so an appended column does not change their results.
- Breaking changes need a new version: removing, renaming or retyping a column; changing nullability or representation; changing the environment rule or the retention window; changing the reader's privileges, settings or naming.
- A breaking change adds a new view and a new contract file, such as `cloud-console-read-contract.v2.json`, next to version 1. Keep the version 1 view and its grants until no deployed console release reads them, then remove them in a separate change. Changing the version number alone does not make a breaking change safe.

## Tests

- `pnpm --filter @obsidion/zkmoney-api test` checks that the constants, the contract file, the view SQL and the provisioner agree. It needs no Docker or network.
- `scripts/run_test.sh packages/backend/zkmoney-api test:pg` checks the migrations, the view and the reader's privileges against a disposable Postgres 16, which it starts beside the suite as a CI3 compose project (`scripts/postgres-suite.sh`). It needs Docker and `python3`. The suite reaches Postgres through node-pg alone, and provisions readers by running the provisioner's SQL, its one `\gexec` included, through `runPsqlScript`.
- `scripts/run_test.sh packages/backend/zkmoney-api test:provisioner` checks the provisioner script and its exit status, and libpq's SCRAM logins, with a real `psql`. It fetches Ubuntu's Postgres 16 server and client into a temporary directory (`packages/backend/zkmoney-api/scripts/provisioner-suite.sh`) and starts a server whose socket trusts every role and whose loopback logins ask for a SCRAM password. The script's TLS settings are not tested.
- CI3 runs `test:pg` on every run, and `test:provisioner` under `ci-full` in an isolated container of its own.
